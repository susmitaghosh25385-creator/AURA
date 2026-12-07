import { uint8ArrayToBase64 } from "./pcmUtils";

export const LIVE_CAMERA_MAX_DIMENSION = 768;
export const LIVE_CAMERA_JPEG_QUALITY = 0.72;
export const LIVE_CAMERA_DEFAULT_INTERVAL_MS = 1000;

export type LiveCameraErrorCode =
  | "UNSUPPORTED_BROWSER"
  | "PERMISSION_DENIED"
  | "NO_CAMERA"
  | "CAMERA_IN_USE"
  | "CAMERA_STREAM_ENDED"
  | "CAMERA_INIT_FAILED";

export class LiveCameraError extends Error {
  readonly code: LiveCameraErrorCode;
  readonly userMessage: string;

  constructor(code: LiveCameraErrorCode, userMessage: string, cause?: unknown) {
    super(userMessage);
    this.name = "LiveCameraError";
    this.code = code;
    this.userMessage = userMessage;
    if (cause !== undefined) {
      this.cause = cause;
    }
  }
}

export interface LiveCameraCallbacks {
  onFrame: (frame: {
    base64Jpeg: string;
    mimeType: "image/jpeg";
    width: number;
    height: number;
  }) => void;
  onError: (error: LiveCameraError) => void;
}

function mapCameraError(err: unknown): LiveCameraError {
  const domErr = err as { name?: string; message?: string };
  if (
    domErr.name === "NotAllowedError" ||
    domErr.name === "PermissionDeniedError"
  ) {
    return new LiveCameraError(
      "PERMISSION_DENIED",
      "Camera permission was denied. Allow camera access in your browser site settings or continue using voice-only conversation.",
      err
    );
  }

  if (
    domErr.name === "NotFoundError" ||
    domErr.name === "DevicesNotFoundError"
  ) {
    return new LiveCameraError(
      "NO_CAMERA",
      "No camera was detected on this device. AURA voice conversation can continue without a camera.",
      err
    );
  }

  if (domErr.name === "NotReadableError" || domErr.name === "TrackStartError") {
    return new LiveCameraError(
      "CAMERA_IN_USE",
      "Your camera appears to be in use by another application.",
      err
    );
  }

  return new LiveCameraError(
    "CAMERA_INIT_FAILED",
    domErr.message || "Unable to start camera stream.",
    err
  );
}

/**
 * Computes scaled output dimensions keeping longest side <= maxDimension.
 */
export function computeScaledDimensions(
  sourceWidth: number,
  sourceHeight: number,
  maxDimension = LIVE_CAMERA_MAX_DIMENSION
): { width: number; height: number } {
  if (sourceWidth <= 0 || sourceHeight <= 0) {
    return { width: 0, height: 0 };
  }
  const longest = Math.max(sourceWidth, sourceHeight);
  if (longest <= maxDimension) {
    return { width: sourceWidth, height: sourceHeight };
  }
  const scale = maxDimension / longest;
  return {
    width: Math.max(1, Math.round(sourceWidth * scale)),
    height: Math.max(1, Math.round(sourceHeight * scale)),
  };
}

export type CameraVoiceCommand = "on" | "pause" | "resume" | "off";

/**
 * Matches explicit spoken camera control phrases without false positives.
 */
export function detectCameraVoiceCommand(
  transcript: string
): CameraVoiceCommand | null {
  const cleaned = transcript.trim().toLowerCase();
  if (!cleaned) {
    return null;
  }

  if (/\b(?:aura[,\s]+)?(?:turn on|switch on|start|enable|open)\s+(?:the\s+)?camera\b/.test(cleaned)) {
    return "on";
  }
  if (/\b(?:aura[,\s]+)?(?:pause|hold)\s+(?:the\s+)?camera\b/.test(cleaned)) {
    return "pause";
  }
  if (/\b(?:aura[,\s]+)?(?:resume|unpause|continue)\s+(?:the\s+)?camera\b/.test(cleaned)) {
    return "resume";
  }
  if (/\b(?:aura[,\s]+)?(?:turn off|switch off|stop|disable|close)\s+(?:the\s+)?camera\b/.test(cleaned)) {
    return "off";
  }

  return null;
}

/**
 * Manages explicit camera capture and throttled JPEG frame emission for Gemini Live.
 * Never persists frames to disk or storage; clears timers and stops tracks cleanly.
 */
export class LiveCameraStreamer {
  private stream: MediaStream | null = null;
  private videoElement: HTMLVideoElement | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private timerId: number | null = null;
  private callbacks: LiveCameraCallbacks | null = null;
  private intervalMs = LIVE_CAMERA_DEFAULT_INTERVAL_MS;
  private active = false;
  private paused = false;
  private encodingFrame = false;
  private startGeneration = 0;

  get isActive(): boolean {
    return this.active;
  }

  get isPaused(): boolean {
    return this.paused;
  }

  get mediaStream(): MediaStream | null {
    return this.stream;
  }

  async start(
    callbacks: LiveCameraCallbacks,
    options: { intervalMs?: number } = {}
  ): Promise<MediaStream> {
    if (this.active && this.stream) {
      return this.stream;
    }

    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices?.getUserMedia
    ) {
      throw new LiveCameraError(
        "UNSUPPORTED_BROWSER",
        "Camera streaming is not supported in this browser or context. Use Chrome or Edge on localhost or HTTPS."
      );
    }

    this.callbacks = callbacks;
    this.intervalMs = options.intervalMs ?? LIVE_CAMERA_DEFAULT_INTERVAL_MS;
    const generation = ++this.startGeneration;

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: "environment" },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });
    } catch (err) {
      throw mapCameraError(err);
    }

    if (generation !== this.startGeneration) {
      for (const track of stream.getTracks()) {
        track.stop();
      }
      throw new LiveCameraError(
        "CAMERA_STREAM_ENDED",
        "Camera startup was cancelled before permission completed."
      );
    }

    this.stream = stream;
    this.active = true;
    this.paused = false;
    this.encodingFrame = false;

    for (const track of stream.getVideoTracks()) {
      track.onended = () => {
        if (this.active) {
          this.stop();
          callbacks.onError(
            new LiveCameraError(
              "CAMERA_STREAM_ENDED",
              "Camera stream stopped unexpectedly (device disconnected or permission revoked)."
            )
          );
        }
      };
    }

    return stream;
  }

  /**
   * Attaches the live HTMLVideoElement used for preview and frame sampling,
   * and starts the controlled frame loop if not paused.
   */
  attachVideoElement(videoEl: HTMLVideoElement | null): void {
    const alreadyAttached =
      videoEl !== null &&
      this.videoElement === videoEl &&
      videoEl.srcObject === this.stream;

    this.videoElement = videoEl;
    if (!videoEl) {
      return;
    }

    if (this.stream && videoEl.srcObject !== this.stream) {
      videoEl.srcObject = this.stream;
    }

    if (this.active && !this.paused && !alreadyAttached) {
      void videoEl.play().catch(() => undefined);
      this.startFrameLoop();
    }
  }

  setFrameInterval(intervalMs: number): void {
    this.intervalMs = Math.max(400, intervalMs);
    if (this.active && !this.paused && this.videoElement) {
      this.startFrameLoop();
    }
  }

  pause(): void {
    if (!this.active || this.paused) {
      return;
    }
    this.paused = true;
    this.clearFrameLoop();
    if (this.videoElement) {
      this.videoElement.pause();
    }
  }

  resume(): void {
    if (!this.active || !this.paused) {
      return;
    }
    this.paused = false;
    if (this.videoElement) {
      void this.videoElement.play().catch(() => undefined);
      this.startFrameLoop();
    }
  }

  private clearFrameLoop(): void {
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }
  }

  private startFrameLoop(): void {
    this.clearFrameLoop();
    if (!this.active || this.paused) {
      return;
    }

    // Capture an initial frame promptly once video metadata/pixels are ready
    void this.captureAndEmitFrame();

    this.timerId = window.setInterval(() => {
      void this.captureAndEmitFrame();
    }, this.intervalMs);
  }

  private async captureAndEmitFrame(): Promise<void> {
    if (!this.active || this.paused || this.encodingFrame) {
      return;
    }

    const video = this.videoElement;
    if (
      !video ||
      video.readyState < 2 ||
      video.videoWidth === 0 ||
      video.videoHeight === 0
    ) {
      return;
    }

    this.encodingFrame = true;

    try {
      const { width, height } = computeScaledDimensions(
        video.videoWidth,
        video.videoHeight,
        LIVE_CAMERA_MAX_DIMENSION
      );
      if (width === 0 || height === 0) {
        return;
      }

      if (!this.canvas) {
        this.canvas = document.createElement("canvas");
      }
      this.canvas.width = width;
      this.canvas.height = height;

      const ctx = this.canvas.getContext("2d");
      if (!ctx) {
        return;
      }

      ctx.drawImage(video, 0, 0, width, height);

      const blob = await new Promise<Blob | null>((resolve) => {
        this.canvas?.toBlob(resolve, "image/jpeg", LIVE_CAMERA_JPEG_QUALITY);
      });

      // Discard if paused or stopped while JPEG encoding was in progress
      if (!blob || !this.active || this.paused) {
        return;
      }

      const arrayBuffer = await blob.arrayBuffer();
      if (!this.active || this.paused) {
        return;
      }

      const base64Jpeg = uint8ArrayToBase64(new Uint8Array(arrayBuffer));
      this.callbacks?.onFrame({
        base64Jpeg,
        mimeType: "image/jpeg",
        width,
        height,
      });
    } catch {
      // Transient canvas read failures should not crash the voice session
    } finally {
      this.encodingFrame = false;
    }
  }

  stop(): void {
    this.startGeneration++;
    this.active = false;
    this.paused = false;
    this.encodingFrame = false;
    this.clearFrameLoop();

    if (this.videoElement) {
      this.videoElement.srcObject = null;
      this.videoElement = null;
    }

    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.onended = null;
        track.stop();
      }
      this.stream = null;
    }

    this.canvas = null;
    this.callbacks = null;
  }
}
