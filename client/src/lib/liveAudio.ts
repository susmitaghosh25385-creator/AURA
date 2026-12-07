import {
  LIVE_INPUT_SAMPLE_RATE,
  LIVE_OUTPUT_SAMPLE_RATE,
  base64ToUint8Array,
  pcm16BytesToFloat32,
  uint8ArrayToBase64,
} from "./pcmUtils";

export type LiveAudioErrorCode =
  | "UNSUPPORTED_BROWSER"
  | "PERMISSION_DENIED"
  | "NO_MICROPHONE"
  | "MIC_IN_USE"
  | "AUDIO_CONTEXT_FAILED"
  | "WORKLET_LOAD_FAILED"
  | "MIC_STREAM_ENDED";

export class LiveAudioError extends Error {
  readonly code: LiveAudioErrorCode;
  readonly userMessage: string;

  constructor(code: LiveAudioErrorCode, userMessage: string, cause?: unknown) {
    super(userMessage);
    this.name = "LiveAudioError";
    this.code = code;
    this.userMessage = userMessage;
    if (cause !== undefined) {
      this.cause = cause;
    }
  }
}

export interface LiveMicCaptureCallbacks {
  onAudioChunk: (chunk: {
    base64Pcm16: string;
    mimeType: string;
    sampleRate: number;
    rms: number;
  }) => void;
  onError: (error: LiveAudioError) => void;
}

function getAudioContextConstructor(): typeof AudioContext | undefined {
  if (typeof window === "undefined") {
    return undefined;
  }
  return (
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext
  );
}

function mapGetUserMediaError(err: unknown): LiveAudioError {
  const domErr = err as { name?: string; message?: string };
  if (
    domErr.name === "NotAllowedError" ||
    domErr.name === "PermissionDeniedError"
  ) {
    return new LiveAudioError(
      "PERMISSION_DENIED",
      "Microphone permission was denied. Please allow microphone access in your browser site settings and try starting the session again.",
      err
    );
  }

  if (
    domErr.name === "NotFoundError" ||
    domErr.name === "DevicesNotFoundError"
  ) {
    return new LiveAudioError(
      "NO_MICROPHONE",
      "No microphone was detected on this device. Connect a microphone or headset and try again.",
      err
    );
  }

  if (domErr.name === "NotReadableError" || domErr.name === "TrackStartError") {
    return new LiveAudioError(
      "MIC_IN_USE",
      "Your microphone appears to be in use by another application or could not be opened.",
      err
    );
  }

  return new LiveAudioError(
    "AUDIO_CONTEXT_FAILED",
    domErr.message || "Unable to access microphone audio.",
    err
  );
}

/**
 * Captures explicit user-initiated microphone input via AudioWorklet and emits
 * 16 kHz, mono, signed 16-bit little-endian PCM chunks.
 */
export class LiveMicrophoneCapture {
  private stream: MediaStream | null = null;
  private audioContext: AudioContext | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private silentGainNode: GainNode | null = null;
  private active = false;
  private muted = false;

  get isActive(): boolean {
    return this.active;
  }

  get isMuted(): boolean {
    return this.muted;
  }

  async start(callbacks: LiveMicCaptureCallbacks): Promise<void> {
    if (this.active) {
      return;
    }

    const AudioCtx = getAudioContextConstructor();
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices?.getUserMedia ||
      !AudioCtx ||
      typeof AudioWorkletNode === "undefined"
    ) {
      throw new LiveAudioError(
        "UNSUPPORTED_BROWSER",
        "Real-time microphone audio capture (getUserMedia + AudioWorklet) is not supported in this browser or context. Use Chrome or Edge on localhost or HTTPS."
      );
    }

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
        video: false,
      });
    } catch (err) {
      throw mapGetUserMediaError(err);
    }

    this.stream = stream;

    let audioContext: AudioContext;
    try {
      audioContext = new AudioCtx();
      if (audioContext.state === "suspended") {
        await audioContext.resume();
      }
      this.audioContext = audioContext;
    } catch (err) {
      await this.stop();
      throw new LiveAudioError(
        "AUDIO_CONTEXT_FAILED",
        "Browser audio output/input could not be started (AudioContext failed).",
        err
      );
    }

    try {
      await audioContext.audioWorklet.addModule("/audio-capture-worklet.js");
    } catch (err) {
      await this.stop();
      throw new LiveAudioError(
        "WORKLET_LOAD_FAILED",
        "Could not load the microphone audio processor (/audio-capture-worklet.js).",
        err
      );
    }

    try {
      const sourceNode = audioContext.createMediaStreamSource(stream);
      const workletNode = new AudioWorkletNode(
        audioContext,
        "aura-mic-capture-processor",
        {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          channelCount: 1,
        }
      );
      const silentGainNode = audioContext.createGain();
      silentGainNode.gain.value = 0;

      workletNode.port.onmessage = (event: MessageEvent) => {
        if (!this.active || this.muted) {
          return;
        }
        const payload = event.data as
          | {
              type?: string;
              buffer?: ArrayBuffer;
              sampleRate?: number;
              rms?: number;
            }
          | undefined;
        if (payload?.type !== "pcm16" || !(payload.buffer instanceof ArrayBuffer)) {
          return;
        }
        const bytes = new Uint8Array(payload.buffer);
        const base64Pcm16 = uint8ArrayToBase64(bytes);
        callbacks.onAudioChunk({
          base64Pcm16,
          mimeType: `audio/pcm;rate=${LIVE_INPUT_SAMPLE_RATE}`,
          sampleRate: payload.sampleRate ?? LIVE_INPUT_SAMPLE_RATE,
          rms: typeof payload.rms === "number" ? payload.rms : 0,
        });
      };

      for (const track of stream.getAudioTracks()) {
        track.onended = () => {
          if (this.active) {
            void this.stop();
            callbacks.onError(
              new LiveAudioError(
                "MIC_STREAM_ENDED",
                "Microphone input stopped unexpectedly (device disconnected or permission revoked)."
              )
            );
          }
        };
      }

      sourceNode.connect(workletNode);
      workletNode.connect(silentGainNode);
      silentGainNode.connect(audioContext.destination);

      this.sourceNode = sourceNode;
      this.workletNode = workletNode;
      this.silentGainNode = silentGainNode;
      this.active = true;
      this.muted = false;
    } catch (err) {
      await this.stop();
      throw new LiveAudioError(
        "AUDIO_CONTEXT_FAILED",
        "Failed to initialize the microphone audio graph.",
        err
      );
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.stream) {
      for (const track of this.stream.getAudioTracks()) {
        track.enabled = !muted;
      }
    }
    if (this.workletNode) {
      this.workletNode.port.postMessage({ type: "mute", muted });
    }
  }

  async stop(): Promise<void> {
    this.active = false;
    this.muted = false;

    if (this.workletNode) {
      this.workletNode.port.onmessage = null;
      try {
        this.workletNode.disconnect();
      } catch {
        // Ignore disconnect errors during teardown
      }
      this.workletNode = null;
    }

    if (this.sourceNode) {
      try {
        this.sourceNode.disconnect();
      } catch {
        // Ignore disconnect errors during teardown
      }
      this.sourceNode = null;
    }

    if (this.silentGainNode) {
      try {
        this.silentGainNode.disconnect();
      } catch {
        // Ignore disconnect errors during teardown
      }
      this.silentGainNode = null;
    }

    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.onended = null;
        track.stop();
      }
      this.stream = null;
    }

    if (this.audioContext) {
      const ctx = this.audioContext;
      this.audioContext = null;
      if (ctx.state !== "closed") {
        await ctx.close().catch(() => undefined);
      }
    }
  }
}

export interface LivePcmPlayerOptions {
  onSpeakingChange?: (isSpeaking: boolean) => void;
  onError?: (error: LiveAudioError) => void;
}

/**
 * Real-time 24 kHz, mono, signed 16-bit PCM playback queue supporting instant
 * barge-in flushing (server interruption or manual user interruption).
 */
export class LivePcmPlayer {
  private audioContext: AudioContext | null = null;
  private activeSources = new Set<AudioBufferSourceNode>();
  private nextPlayTime = 0;
  private flushGeneration = 0;
  private speaking = false;
  private disposed = false;
  private readonly onSpeakingChange?: (isSpeaking: boolean) => void;
  private readonly onError?: (error: LiveAudioError) => void;

  constructor(options: LivePcmPlayerOptions = {}) {
    this.onSpeakingChange = options.onSpeakingChange;
    this.onError = options.onError;
  }

  get isSpeaking(): boolean {
    return this.speaking;
  }

  private setSpeaking(next: boolean): void {
    if (this.speaking !== next) {
      this.speaking = next;
      this.onSpeakingChange?.(next);
    }
  }

  private async ensureAudioContext(): Promise<AudioContext> {
    if (this.disposed) {
      throw new LiveAudioError(
        "AUDIO_CONTEXT_FAILED",
        "Playback audio context has already been closed."
      );
    }

    if (!this.audioContext || this.audioContext.state === "closed") {
      const AudioCtx = getAudioContextConstructor();
      if (!AudioCtx) {
        throw new LiveAudioError(
          "UNSUPPORTED_BROWSER",
          "Web Audio API is not supported in this browser."
        );
      }

      try {
        this.audioContext = new AudioCtx({
          sampleRate: LIVE_OUTPUT_SAMPLE_RATE,
        });
      } catch {
        // Fallback to browser default rate; AudioBuffer @ 24 kHz still resamples cleanly
        this.audioContext = new AudioCtx();
      }
    }

    if (this.audioContext.state === "suspended") {
      await this.audioContext.resume();
    }

    return this.audioContext;
  }

  /**
   * Decodes a Base64 signed 16-bit 24 kHz mono PCM chunk and schedules seamless playback.
   */
  async enqueueBase64Pcm(base64Pcm16: string): Promise<void> {
    if (this.disposed || !base64Pcm16) {
      return;
    }

    const generationAtStart = this.flushGeneration;

    let ctx: AudioContext;
    try {
      ctx = await this.ensureAudioContext();
    } catch (err) {
      const audioErr =
        err instanceof LiveAudioError
          ? err
          : new LiveAudioError(
              "AUDIO_CONTEXT_FAILED",
              "Could not start audio playback context.",
              err
            );
      this.onError?.(audioErr);
      return;
    }

    // Drop stale audio if flush() or dispose() happened while resuming AudioContext
    if (this.disposed || generationAtStart !== this.flushGeneration) {
      return;
    }

    const bytes = base64ToUint8Array(base64Pcm16);
    const floatSamples = pcm16BytesToFloat32(bytes);
    if (floatSamples.length === 0) {
      return;
    }

    const buffer = ctx.createBuffer(
      1,
      floatSamples.length,
      LIVE_OUTPUT_SAMPLE_RATE
    );
    buffer.getChannelData(0).set(floatSamples);

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);

    const now = ctx.currentTime;
    const startAt = Math.max(now + 0.015, this.nextPlayTime);
    this.nextPlayTime = startAt + buffer.duration;

    this.activeSources.add(source);
    this.setSpeaking(true);

    source.onended = () => {
      this.activeSources.delete(source);
      try {
        source.disconnect();
      } catch {
        // Ignore
      }
      if (this.activeSources.size === 0) {
        this.nextPlayTime = 0;
        this.setSpeaking(false);
      }
    };

    source.start(startAt);
  }

  /**
   * Immediately stops all active/queued audio buffers and resets playback timing.
   * Used for Gemini serverContent.interrupted signals and manual interruption.
   */
  flush(): void {
    this.flushGeneration++;
    this.nextPlayTime = 0;

    for (const source of this.activeSources) {
      source.onended = null;
      try {
        source.stop();
      } catch {
        // Ignore if source already finished
      }
      try {
        source.disconnect();
      } catch {
        // Ignore
      }
    }

    this.activeSources.clear();
    this.setSpeaking(false);
  }

  /**
   * Flushes queued audio and closes the playback AudioContext.
   */
  async dispose(): Promise<void> {
    this.disposed = true;
    this.flush();

    if (this.audioContext) {
      const ctx = this.audioContext;
      this.audioContext = null;
      if (ctx.state !== "closed") {
        await ctx.close().catch(() => undefined);
      }
    }
  }
}
