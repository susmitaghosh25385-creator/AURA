import {
  GoogleGenAI,
  Modality,
  type LiveCallbacks,
  type LiveServerMessage,
  type Session,
} from "@google/genai";
import {
  AURA_LANGUAGES,
  type ApiErrorResponse,
  type AuraLanguage,
  type LiveTokenResponse,
} from "@shared/types";
import {
  LiveAudioError,
  LiveMicrophoneCapture,
  LivePcmPlayer,
} from "./liveAudio";
import { apiUrl } from "./api";

export type LiveSessionState =
  | "idle"
  | "requesting_mic"
  | "fetching_token"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "ended"
  | "error";

export interface LiveSessionCallbacks {
  onStateChange?: (state: LiveSessionState) => void;
  onSpeakingChange?: (isSpeaking: boolean) => void;
  onMicLevel?: (rms: number) => void;
  onInterimInputTranscript?: (text: string) => void;
  onUserTranscriptFinal?: (text: string) => void;
  onOutputTranscriptChunk?: (text: string) => void;
  onOutputTurnComplete?: (fullText: string, interrupted: boolean) => void;
  onInterrupted?: () => void;
  onError?: (message: string, code: string) => void;
  onSessionClosed?: (reason?: string) => void;
}

export interface LiveSessionDependencies {
  fetchToken?: (
    language: AuraLanguage,
    signal: AbortSignal
  ) => Promise<LiveTokenResponse>;
  connectLive?: (
    tokenData: LiveTokenResponse,
    callbacks: LiveCallbacks,
    resumptionHandle?: string
  ) => Promise<Session>;
  createMicCapture?: () => LiveMicrophoneCapture;
  createPcmPlayer?: (options: {
    onSpeakingChange?: (isSpeaking: boolean) => void;
    onError?: (error: LiveAudioError) => void;
  }) => LivePcmPlayer;
}

async function defaultFetchToken(
  language: AuraLanguage,
  signal: AbortSignal
): Promise<LiveTokenResponse> {
  const response = await fetch(apiUrl("/api/live/token"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ language }),
    signal,
  });

  if (!response.ok) {
    const errBody = (await response.json().catch(() => null)) as
      | ApiErrorResponse
      | null;
    throw new Error(
      errBody?.error ||
        `Unable to start Live session (HTTP ${response.status}).`
    );
  }

  return (await response.json()) as LiveTokenResponse;
}

async function defaultConnectLive(
  tokenData: LiveTokenResponse,
  callbacks: LiveCallbacks,
  resumptionHandle?: string
): Promise<Session> {
  const ai = new GoogleGenAI({
    apiKey: tokenData.token,
    httpOptions: { apiVersion: "v1alpha" },
  });

  return ai.live.connect({
    model: tokenData.model,
    config: {
      responseModalities: [Modality.AUDIO],
      speechConfig: {
        languageCode: tokenData.language,
        voiceConfig: {
          prebuiltVoiceConfig: {
            voiceName: tokenData.voiceName,
          },
        },
      },
      systemInstruction: tokenData.systemInstruction,
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      contextWindowCompression: {
        slidingWindow: {},
      },
      ...(resumptionHandle
        ? { sessionResumption: { handle: resumptionHandle } }
        : {}),
    },
    callbacks,
  });
}

function buildLiveInstructionText(language: AuraLanguage): string {
  const lang = AURA_LANGUAGES[language];
  return [
    "You are AURA Live Companion, a calm, natural voice-first accessibility assistant for visually impaired users.",
    `Always speak and respond in ${lang.englishName} (${lang.nativeName}) unless the user explicitly asks to switch languages.`,
    "Keep spoken answers concise, clear, and conversational.",
    "When live camera frames are shared, answer questions from what is directly visible in the current view, and clearly state if the image is blurry, dark, blocked, or out of frame.",
    "CRITICAL SAFETY RULE: Never claim that an area, path, or environment is safe, clear, or obstacle-free, never promise exact spatial distances, and note that AURA is an assistive companion—not a replacement for a white cane or guide dog.",
  ].join(" ");
}

/**
 * Manages a genuine bidirectional Gemini Live API WebSocket voice session:
 * - Explicit microphone capture (16 kHz PCM)
 * - Ephemeral-token authentication via backend /api/live/token
 * - 24 kHz PCM playback with instant barge-in flushing on serverContent.interrupted
 * - Input/output transcription & mid-session language updates
 * - Full resource teardown on End Session or error
 */
export class LiveSessionController {
  private readonly callbacks: LiveSessionCallbacks;
  private readonly deps: Required<LiveSessionDependencies>;

  private state: LiveSessionState = "idle";
  private currentLanguage: AuraLanguage = "en";
  private session: Session | null = null;
  private micCapture: LiveMicrophoneCapture | null = null;
  private player: LivePcmPlayer | null = null;
  private startAbortController: AbortController | null = null;

  private starting = false;
  private closingIntentionally = false;
  private reconnecting = false;
  private resumptionHandle: string | undefined;

  private pendingInputTranscript = "";
  private pendingOutputTranscript = "";
  private turnWasInterrupted = false;

  constructor(
    callbacks: LiveSessionCallbacks = {},
    deps: LiveSessionDependencies = {}
  ) {
    this.callbacks = callbacks;
    this.deps = {
      fetchToken: deps.fetchToken ?? defaultFetchToken,
      connectLive: deps.connectLive ?? defaultConnectLive,
      createMicCapture:
        deps.createMicCapture ?? (() => new LiveMicrophoneCapture()),
      createPcmPlayer:
        deps.createPcmPlayer ?? ((opts) => new LivePcmPlayer(opts)),
    };
  }

  get currentState(): LiveSessionState {
    return this.state;
  }

  get isConnected(): boolean {
    return this.state === "connected" && this.session !== null;
  }

  get isMuted(): boolean {
    return this.micCapture?.isMuted ?? false;
  }

  private setState(next: LiveSessionState): void {
    if (this.state !== next) {
      this.state = next;
      this.callbacks.onStateChange?.(next);
    }
  }

  async start(language: AuraLanguage): Promise<void> {
    if (this.starting || this.session) {
      return;
    }

    this.starting = true;
    this.closingIntentionally = false;
    this.reconnecting = false;
    this.currentLanguage = language;
    this.resumptionHandle = undefined;
    this.pendingInputTranscript = "";
    this.pendingOutputTranscript = "";
    this.turnWasInterrupted = false;

    const abortController = new AbortController();
    this.startAbortController = abortController;
    const timeoutId = globalThis.setTimeout(() => {
      abortController.abort();
    }, 25_000);

    try {
      // 1. Request microphone explicitly first (avoids minting tokens if mic is denied)
      this.setState("requesting_mic");
      const mic = this.deps.createMicCapture();
      this.micCapture = mic;

      await mic.start({
        onAudioChunk: (chunk) => {
          this.callbacks.onMicLevel?.(chunk.rms);
          if (this.session && !this.reconnecting && this.state === "connected") {
            try {
              this.session.sendRealtimeInput({
                audio: {
                  data: chunk.base64Pcm16,
                  mimeType: chunk.mimeType,
                },
              });
            } catch {
              // Ignore transient send errors while closing/reconnecting
            }
          }
        },
        onError: (audioErr) => {
          this.callbacks.onError?.(audioErr.userMessage, audioErr.code);
          void this.stopWithError();
        },
      });

      if (abortController.signal.aborted) {
        await this.cleanupMedia();
        return;
      }

      // 2. Initialize 24 kHz PCM playback queue
      const player = this.deps.createPcmPlayer({
        onSpeakingChange: (speaking) => {
          this.callbacks.onSpeakingChange?.(speaking);
        },
        onError: (audioErr) => {
          this.callbacks.onError?.(audioErr.userMessage, audioErr.code);
        },
      });
      this.player = player;

      // 3. Mint short-lived ephemeral token from backend (GEMINI_API_KEY never leaves server)
      this.setState("fetching_token");
      const tokenData = await this.deps.fetchToken(
        language,
        abortController.signal
      );

      if (abortController.signal.aborted) {
        await this.cleanupMedia();
        return;
      }

      // 4. Open bidirectional WebSocket via @google/genai using ephemeral token
      this.setState("connecting");
      const session = await this.openLiveWebSocket(tokenData);

      if (this.closingIntentionally || abortController.signal.aborted) {
        try {
          session.close();
        } catch {
          // Ignore
        }
        await this.cleanupMedia();
        return;
      }

      this.session = session;
      this.setState("connected");
    } catch (err) {
      await this.cleanupMedia();
      if (this.closingIntentionally) {
        this.setState("ended");
        return;
      }

      this.setState("error");
      if (err instanceof LiveAudioError) {
        this.callbacks.onError?.(err.userMessage, err.code);
      } else if (abortController.signal.aborted) {
        this.callbacks.onError?.(
          "Live session setup timed out. Please check your connection and try again.",
          "LIVE_CONNECT_TIMEOUT"
        );
      } else {
        const message =
          err instanceof Error
            ? err.message
            : "Unable to connect to Gemini Live Companion.";
        this.callbacks.onError?.(message, "LIVE_CONNECTION_FAILED");
      }
    } finally {
      globalThis.clearTimeout(timeoutId);
      if (this.startAbortController === abortController) {
        this.startAbortController = null;
      }
      this.starting = false;
    }
  }

  private async openLiveWebSocket(
    tokenData: LiveTokenResponse,
    resumptionHandle?: string
  ): Promise<Session> {
    return this.deps.connectLive(
      tokenData,
      {
        onmessage: (message) => {
          this.handleServerMessage(message);
        },
        onerror: (event) => {
          if (this.closingIntentionally) {
            return;
          }
          const detail =
            event?.message || "A Live WebSocket transport error occurred.";
          this.callbacks.onError?.(detail, "LIVE_WEBSOCKET_ERROR");
        },
        onclose: (event) => {
          if (this.closingIntentionally || this.reconnecting) {
            return;
          }
          this.session = null;
          this.flushPendingTranscripts();
          const reason =
            event?.reason ||
            (event?.code && event.code !== 1000
              ? `Live connection closed (code ${event.code}).`
              : "Live session ended.");
          void this.cleanupMedia().then(() => {
            this.setState(
              event?.code && event.code !== 1000 ? "error" : "ended"
            );
            if (event?.code && event.code !== 1000) {
              this.callbacks.onError?.(reason, "LIVE_CONNECTION_CLOSED");
            }
            this.callbacks.onSessionClosed?.(reason);
          });
        },
      },
      resumptionHandle
    );
  }

  /**
   * Processes incoming LiveServerMessage events: audio chunks, barge-in
   * interruptions, transcriptions, turn completion, and GoAway rollover.
   */
  handleServerMessage(message: LiveServerMessage): void {
    if (message.sessionResumptionUpdate?.resumable) {
      if (message.sessionResumptionUpdate.newHandle) {
        this.resumptionHandle = message.sessionResumptionUpdate.newHandle;
      }
    }

    if (message.goAway && !this.closingIntentionally && !this.reconnecting) {
      void this.reconnectOnGoAway();
    }

    const content = message.serverContent;
    if (!content) {
      return;
    }

    // Immediate barge-in interruption handling
    if (content.interrupted === true) {
      this.turnWasInterrupted = true;
      this.player?.flush();
      this.callbacks.onInterrupted?.();
      this.finalizeOutputTurn(true);
    }

    // Process ALL parts in modelTurn simultaneously
    if (content.modelTurn?.parts) {
      this.finalizeInputTurn();
      for (const part of content.modelTurn.parts) {
        if (
          part.inlineData?.data &&
          (!part.inlineData.mimeType ||
            part.inlineData.mimeType.startsWith("audio/"))
        ) {
          void this.player?.enqueueBase64Pcm(part.inlineData.data);
        }
      }
    }

    if (content.interimInputTranscription?.text) {
      this.callbacks.onInterimInputTranscript?.(
        content.interimInputTranscription.text
      );
    }

    if (content.inputTranscription?.text) {
      this.pendingInputTranscript += content.inputTranscription.text;
      this.callbacks.onInterimInputTranscript?.(this.pendingInputTranscript);
      if (content.inputTranscription.finished) {
        this.finalizeInputTurn();
      }
    }

    if (content.outputTranscription?.text) {
      this.pendingOutputTranscript += content.outputTranscription.text;
      this.callbacks.onOutputTranscriptChunk?.(this.pendingOutputTranscript);
      if (content.outputTranscription.finished) {
        this.finalizeOutputTurn(this.turnWasInterrupted);
      }
    }

    if (content.turnComplete === true) {
      this.finalizeInputTurn();
      this.finalizeOutputTurn(this.turnWasInterrupted);
      this.turnWasInterrupted = false;
    }
  }

  private finalizeInputTurn(): void {
    const cleaned = this.pendingInputTranscript.trim();
    if (cleaned) {
      this.pendingInputTranscript = "";
      this.callbacks.onUserTranscriptFinal?.(cleaned);
    }
  }

  private finalizeOutputTurn(interrupted: boolean): void {
    const cleaned = this.pendingOutputTranscript.trim();
    if (cleaned) {
      this.pendingOutputTranscript = "";
      this.callbacks.onOutputTurnComplete?.(cleaned, interrupted);
    }
  }

  private flushPendingTranscripts(): void {
    this.finalizeInputTurn();
    this.finalizeOutputTurn(this.turnWasInterrupted);
    this.turnWasInterrupted = false;
  }

  private async reconnectOnGoAway(): Promise<void> {
    if (this.reconnecting || this.closingIntentionally) {
      return;
    }
    this.reconnecting = true;
    this.setState("reconnecting");

    const oldSession = this.session;
    this.session = null;
    if (oldSession) {
      try {
        oldSession.close();
      } catch {
        // Ignore
      }
    }

    const controller = new AbortController();
    const timer = globalThis.setTimeout(() => controller.abort(), 20_000);
    try {
      const tokenData = await this.deps.fetchToken(
        this.currentLanguage,
        controller.signal
      );
      if (this.closingIntentionally) {
        return;
      }
      const nextSession = await this.openLiveWebSocket(
        tokenData,
        this.resumptionHandle
      );
      if (this.closingIntentionally) {
        nextSession.close();
        return;
      }
      this.session = nextSession;
      this.setState("connected");
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : "Live session ended during rollover.";
      this.callbacks.onError?.(message, "LIVE_RECONNECT_FAILED");
      await this.stopWithError();
    } finally {
      globalThis.clearTimeout(timer);
      this.reconnecting = false;
    }
  }

  setMuted(muted: boolean): void {
    this.micCapture?.setMuted(muted);
    if (muted && this.session && this.state === "connected") {
      try {
        this.session.sendRealtimeInput({ audioStreamEnd: true });
      } catch {
        // Ignore if socket is closing
      }
    }
  }

  /**
   * Sends a single compressed JPEG camera frame over the active Live WebSocket
   * via session.sendRealtimeInput({ video }) without blocking microphone audio.
   */
  sendVideoFrame(
    base64Jpeg: string,
    mimeType: "image/jpeg" = "image/jpeg"
  ): boolean {
    if (
      !base64Jpeg ||
      !this.session ||
      this.reconnecting ||
      this.closingIntentionally ||
      this.state !== "connected"
    ) {
      return false;
    }

    try {
      this.session.sendRealtimeInput({
        video: {
          data: base64Jpeg,
          mimeType,
        },
      });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Manually interrupts AURA mid-speech: immediately flushes the 24 kHz audio
   * playback queue and notifies the Live session to halt current output.
   */
  interrupt(): void {
    this.turnWasInterrupted = true;
    this.player?.flush();
    this.finalizeOutputTurn(true);
    this.callbacks.onInterrupted?.();

    if (this.session && this.state === "connected") {
      try {
        this.session.sendClientContent({
          turns: [],
          turnComplete: false,
        });
      } catch {
        // Ignore if session is closing
      }
    }
  }

  /**
   * Updates response language during an active session without breaking context.
   */
  updateLanguage(nextLanguage: AuraLanguage): void {
    if (this.currentLanguage === nextLanguage) {
      return;
    }
    this.currentLanguage = nextLanguage;
    if (!this.session || this.state !== "connected") {
      return;
    }

    const meta = AURA_LANGUAGES[nextLanguage];
    try {
      this.session.sendContextUpdate({
        systemInstruction: buildLiveInstructionText(nextLanguage),
      });
    } catch {
      // Some constrained tokens may ignore sendContextUpdate; follow up via turn context
    }

    try {
      this.session.sendClientContent({
        turns: [
          {
            role: "user",
            parts: [
              {
                text: `[System note: The user switched language to ${meta.englishName} (${meta.nativeName}). Respond in ${meta.englishName} (${meta.nativeName}) from now on while keeping full conversation context.]`,
              },
            ],
          },
        ],
        turnComplete: false,
      });
    } catch {
      // Ignore if session is closing
    }
  }

  private async cleanupMedia(): Promise<void> {
    if (this.micCapture) {
      await this.micCapture.stop();
      this.micCapture = null;
    }
    if (this.player) {
      await this.player.dispose();
      this.player = null;
    }
    this.callbacks.onMicLevel?.(0);
    this.callbacks.onSpeakingChange?.(false);
  }

  private async stopWithError(): Promise<void> {
    this.closingIntentionally = true;
    this.startAbortController?.abort();
    const activeSession = this.session;
    this.session = null;
    if (activeSession) {
      try {
        activeSession.close();
      } catch {
        // Ignore
      }
    }
    this.flushPendingTranscripts();
    await this.cleanupMedia();
    this.setState("error");
  }

  /**
   * Cleanly ends the Live session, closes WebSocket, stops microphone tracks,
   * and disposes audio playback resources.
   */
  async stop(): Promise<void> {
    this.closingIntentionally = true;
    this.startAbortController?.abort();

    const activeSession = this.session;
    this.session = null;
    if (activeSession) {
      try {
        activeSession.close();
      } catch {
        // Ignore
      }
    }

    this.flushPendingTranscripts();
    await this.cleanupMedia();
    this.setState("ended");
    this.callbacks.onSessionClosed?.("Session ended by user.");
  }
}
