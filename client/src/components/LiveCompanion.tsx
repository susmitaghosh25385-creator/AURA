import {
  AlertTriangle,
  Camera,
  CameraOff,
  Headphones,
  Languages,
  Loader2,
  Mic,
  MicOff,
  Pause,
  PhoneOff,
  Play,
  Radio,
  ShieldAlert,
  Square,
  Video,
  Volume2,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { AURA_LANGUAGES } from "@shared/types";
import { useAura } from "../context/AuraContext";
import {
  LIVE_CAMERA_DEFAULT_INTERVAL_MS,
  LiveCameraError,
  LiveCameraStreamer,
  detectCameraVoiceCommand,
} from "../lib/liveCamera";
import {
  LiveSessionController,
  type LiveSessionState,
} from "../lib/liveSession";

type LiveUiStatus =
  | "ready"
  | "connecting"
  | "listening"
  | "speaking"
  | "muted"
  | "reconnecting"
  | "permission_denied"
  | "error";

interface LiveTranscriptItem {
  id: string;
  role: "user" | "aura";
  text: string;
  interrupted?: boolean;
  timestamp: string;
}

const STATUS_META: Record<
  LiveUiStatus,
  { label: string; description: string }
> = {
  ready: {
    label: "Ready",
    description:
      "Microphone is inactive. Press Start Session when you are ready to talk with AURA.",
  },
  connecting: {
    label: "Connecting",
    description:
      "Requesting microphone access and establishing a secure Gemini Live session.",
  },
  listening: {
    label: "Listening",
    description:
      "Microphone is active. Speak naturally; AURA will respond by voice.",
  },
  speaking: {
    label: "AURA Speaking",
    description:
      "AURA is speaking. Speak anytime or press Interrupt AURA (or Escape) to stop.",
  },
  muted: {
    label: "Muted",
    description:
      "Microphone is muted while the Live session stays connected.",
  },
  reconnecting: {
    label: "Reconnecting",
    description:
      "Refreshing your Live session connection while keeping conversation context.",
  },
  permission_denied: {
    label: "Permission Denied",
    description:
      "Microphone permission was denied. Enable microphone access in browser settings and retry.",
  },
  error: {
    label: "Connection Error",
    description:
      "The Live session could not stay connected. Review the error below and try again.",
  },
};

type LiveCameraUiStatus = "off" | "requesting" | "active" | "paused" | "error";

const CAMERA_STATUS_META: Record<
  LiveCameraUiStatus,
  { label: string; description: string }
> = {
  off: {
    label: "Camera Off",
    description:
      "Camera is off. Voice conversation works normally without camera access.",
  },
  requesting: {
    label: "Requesting Camera Permission",
    description: "Waiting for your browser camera permission.",
  },
  active: {
    label: "Camera Active",
    description:
      "Camera preview is active. Compressed frames are shared only while a Live voice session is connected.",
  },
  paused: {
    label: "Camera Paused",
    description:
      "Camera sharing is paused. No frames are sent while voice conversation continues.",
  },
  error: {
    label: "Camera Error",
    description:
      "Camera could not be started. Voice conversation continues normally.",
  },
};

export function LiveCompanion({
  registerEndSession,
  registerStopCamera,
}: {
  registerEndSession?: (fn: () => Promise<void>) => void;
  registerStopCamera?: (fn: () => void) => void;
}) {
  const {
    settings,
    setMicState,
    setCameraState,
    addTurn,
    playEarcon,
    announce,
    stopSpeaking: stopSnapshotSpeaking,
    backendHealth,
  } = useAura();

  const [sessionState, setSessionState] = useState<LiveSessionState>("idle");
  const [isAuraSpeaking, setIsAuraSpeaking] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [permissionDenied, setPermissionDenied] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  const [liveTranscript, setLiveTranscript] = useState<LiveTranscriptItem[]>(
    []
  );
  const [interimUserText, setInterimUserText] = useState("");
  const [interimAuraText, setInterimAuraText] = useState("");

  const [cameraStatus, setCameraStatus] = useState<LiveCameraUiStatus>("off");
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [frameIntervalMs, setFrameIntervalMs] = useState<number>(
    LIVE_CAMERA_DEFAULT_INTERVAL_MS
  );
  const [framesSent, setFramesSent] = useState(0);

  const controllerRef = useRef<LiveSessionController | null>(null);
  const cameraStreamerRef = useRef<LiveCameraStreamer | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const isMountedRef = useRef(true);
  const activeLanguageRef = useRef(settings.language);
  const lastAnnouncedUiStatusRef = useRef<LiveUiStatus>("ready");
  const transcriptEndRef = useRef<HTMLDivElement | null>(null);
  const cameraStatusRef = useRef<LiveCameraUiStatus>("off");
  const frameIntervalMsRef = useRef<number>(LIVE_CAMERA_DEFAULT_INTERVAL_MS);

  useEffect(() => {
    cameraStatusRef.current = cameraStatus;
  }, [cameraStatus]);

  useEffect(() => {
    frameIntervalMsRef.current = frameIntervalMs;
  }, [frameIntervalMs]);

  useEffect(() => {
    activeLanguageRef.current = settings.language;
  }, [settings.language]);

  const isSessionActive =
    sessionState === "connected" || sessionState === "reconnecting";
  const isSessionBusy =
    sessionState === "requesting_mic" ||
    sessionState === "fetching_token" ||
    sessionState === "connecting" ||
    isSessionActive;

  let uiStatus: LiveUiStatus = "ready";
  if (permissionDenied) {
    uiStatus = "permission_denied";
  } else if (sessionState === "error") {
    uiStatus = "error";
  } else if (
    sessionState === "requesting_mic" ||
    sessionState === "fetching_token" ||
    sessionState === "connecting"
  ) {
    uiStatus = "connecting";
  } else if (sessionState === "reconnecting") {
    uiStatus = "reconnecting";
  } else if (sessionState === "connected") {
    if (isMuted) {
      uiStatus = "muted";
    } else if (isAuraSpeaking) {
      uiStatus = "speaking";
    } else {
      uiStatus = "listening";
    }
  }

  // Announce meaningful major status transitions without flooding screen readers
  useEffect(() => {
    if (lastAnnouncedUiStatusRef.current === uiStatus) {
      return;
    }
    const prev = lastAnnouncedUiStatusRef.current;
    lastAnnouncedUiStatusRef.current = uiStatus;

    // Avoid chatter on rapid listening <-> speaking flips during normal turn-taking
    if (
      (prev === "listening" && uiStatus === "speaking") ||
      (prev === "speaking" && uiStatus === "listening")
    ) {
      return;
    }

    announce(`Live Companion status: ${STATUS_META[uiStatus].label}.`);
  }, [announce, uiStatus]);

  // Keep transcript scrolled to newest output
  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [liveTranscript, interimUserText, interimAuraText]);

  // Apply mid-session language switches without terminating the Live session
  useEffect(() => {
    const controller = controllerRef.current;
    if (!controller || !isSessionActive) {
      return;
    }
    controller.updateLanguage(settings.language);
    const meta = AURA_LANGUAGES[settings.language];
    setStatusNotice(
      `Active language updated to ${meta.englishName} (${meta.nativeName}). Conversation context preserved.`
    );
  }, [isSessionActive, settings.language]);

  // Attach live video element once rendered while camera is active or paused
  useEffect(() => {
    if (
      (cameraStatus === "active" || cameraStatus === "paused") &&
      videoRef.current &&
      cameraStreamerRef.current
    ) {
      cameraStreamerRef.current.attachVideoElement(videoRef.current);
    }
  }, [cameraStatus]);

  const handleStopCamera = useCallback(
    (silent = false) => {
      if (cameraStreamerRef.current) {
        cameraStreamerRef.current.stop();
        cameraStreamerRef.current = null;
      }
      if (videoRef.current) {
        videoRef.current.srcObject = null;
      }
      if (!isMountedRef.current) {
        setCameraState("off");
        return;
      }
      setCameraStatus("off");
      setCameraError(null);
      setFramesSent(0);
      setCameraState("off");
      if (!silent) {
        setStatusNotice(
          "Camera turned off. Voice conversation remains unaffected."
        );
        announce("Camera turned off.");
        playEarcon("stop");
      }
    },
    [announce, playEarcon, setCameraState]
  );

  const handlePauseCamera = useCallback(() => {
    const streamer = cameraStreamerRef.current;
    if (!streamer || !streamer.isActive || streamer.isPaused) {
      return;
    }
    streamer.pause();
    setCameraStatus("paused");
    setCameraState("paused");
    setStatusNotice(
      "Camera paused. Frame transmission stopped while voice continues."
    );
    announce("Camera paused.");
  }, [announce, setCameraState]);

  const handleResumeCamera = useCallback(() => {
    const streamer = cameraStreamerRef.current;
    if (!streamer || !streamer.isActive || !streamer.isPaused) {
      return;
    }
    streamer.resume();
    setCameraStatus("active");
    setCameraState("active");
    setStatusNotice("Camera resumed.");
    announce("Camera resumed.");
  }, [announce, setCameraState]);

  const handleStartCamera = useCallback(
    async (trigger: "button" | "voice" = "button") => {
      if (
        cameraStatusRef.current === "requesting" ||
        cameraStatusRef.current === "active"
      ) {
        return;
      }

      if (
        cameraStatusRef.current === "paused" &&
        cameraStreamerRef.current?.isActive
      ) {
        handleResumeCamera();
        return;
      }

      setCameraError(null);
      setCameraStatus("requesting");
      setCameraState("requesting");
      announce("Requesting camera permission.");

      const streamer = new LiveCameraStreamer();
      cameraStreamerRef.current = streamer;

      try {
        await streamer.start(
          {
            onFrame: (frame) => {
              if (!isMountedRef.current || cameraStreamerRef.current !== streamer) {
                return;
              }
              const sent = controllerRef.current?.sendVideoFrame(
                frame.base64Jpeg,
                frame.mimeType
              );
              if (sent) {
                setFramesSent((prev) => prev + 1);
              }
            },
            onError: (camErr) => {
              if (!isMountedRef.current || cameraStreamerRef.current !== streamer) {
                return;
              }
              cameraStreamerRef.current = null;
              setCameraStatus("error");
              setCameraError(camErr.userMessage);
              setCameraState(
                camErr.code === "PERMISSION_DENIED" ? "denied" : "unavailable"
              );
              playEarcon("error");
              announce(`Camera error: ${camErr.userMessage}`);
            },
          },
          { intervalMs: frameIntervalMsRef.current }
        );

        if (!isMountedRef.current || cameraStreamerRef.current !== streamer) {
          streamer.stop();
          return;
        }

        setFramesSent(0);
        setCameraStatus("active");
        setCameraState("active");
        playEarcon("capture");
        setStatusNotice(
          controllerRef.current?.isConnected
            ? "Camera active and streaming to your Live session."
            : "Camera active. Start Live Session whenever you are ready to talk about what AURA sees."
        );
        announce("Camera active.");
      } catch (err) {
        if (!isMountedRef.current || cameraStreamerRef.current !== streamer) {
          streamer.stop();
          return;
        }
        cameraStreamerRef.current = null;
        const camErr =
          err instanceof LiveCameraError
            ? err
            : new LiveCameraError(
                "CAMERA_INIT_FAILED",
                err instanceof Error
                  ? err.message
                  : "Unable to start camera."
              );
        const voiceHint =
          trigger === "voice" && camErr.code === "PERMISSION_DENIED"
            ? " Please use the visible Turn Camera ON button to grant browser permission."
            : "";
        setCameraStatus("error");
        setCameraError(`${camErr.userMessage}${voiceHint}`);
        setCameraState(
          camErr.code === "PERMISSION_DENIED"
            ? "denied"
            : camErr.code === "NO_CAMERA" || camErr.code === "UNSUPPORTED_BROWSER"
            ? "unavailable"
            : "off"
        );
        playEarcon("error");
        announce(`Camera error: ${camErr.userMessage}`);
      }
    },
    [
      announce,
      handleResumeCamera,
      playEarcon,
      setCameraState,
    ]
  );

  useEffect(() => {
    if (registerStopCamera) {
      registerStopCamera(() => handleStopCamera());
    }
  }, [handleStopCamera, registerStopCamera]);

  const handleEndSession = useCallback(async () => {
    if (cameraStreamerRef.current) {
      cameraStreamerRef.current.stop();
      cameraStreamerRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    const controller = controllerRef.current;
    if (controller) {
      await controller.stop();
      controllerRef.current = null;
    }
    if (!isMountedRef.current) {
      return;
    }
    setIsMuted(false);
    setIsAuraSpeaking(false);
    setMicLevel(0);
    setInterimUserText("");
    setInterimAuraText("");
    setCameraStatus("off");
    setCameraError(null);
    setFramesSent(0);
    setCameraState("off");
    setStatusNotice(
      "Live session ended. Microphone and camera are now inactive."
    );
    setMicState("off");
    playEarcon("stop");
  }, [playEarcon, setCameraState, setMicState]);

  useEffect(() => {
    if (registerEndSession) {
      registerEndSession(handleEndSession);
    }
  }, [handleEndSession, registerEndSession]);

  // Cleanup on unmount and page unload/hide to prevent mic or WebSocket leaks
  useEffect(() => {
    isMountedRef.current = true;

    function handlePageExit() {
      if (cameraStreamerRef.current) {
        cameraStreamerRef.current.stop();
        cameraStreamerRef.current = null;
      }
      if (controllerRef.current) {
        void controllerRef.current.stop();
        controllerRef.current = null;
      }
      setCameraState("off");
      setMicState("off");
    }

    window.addEventListener("beforeunload", handlePageExit);
    window.addEventListener("pagehide", handlePageExit);

    return () => {
      isMountedRef.current = false;
      window.removeEventListener("beforeunload", handlePageExit);
      window.removeEventListener("pagehide", handlePageExit);
      if (cameraStreamerRef.current) {
        cameraStreamerRef.current.stop();
        cameraStreamerRef.current = null;
      }
      if (controllerRef.current) {
        void controllerRef.current.stop();
        controllerRef.current = null;
      }
      setCameraState("off");
      setMicState("off");
    };
  }, [setCameraState, setMicState]);

  const handleInterrupt = useCallback(() => {
    const controller = controllerRef.current;
    if (!controller || !isSessionActive) {
      return;
    }
    controller.interrupt();
    setInterimAuraText("");
    setIsAuraSpeaking(false);
    setStatusNotice("AURA response interrupted.");
    playEarcon("stop");
    announce("AURA interrupted.");
  }, [announce, isSessionActive, playEarcon]);

  // Escape shortcut active ONLY during a Live session and outside text inputs
  useEffect(() => {
    if (!isSessionActive) {
      return;
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") {
        return;
      }
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }

      event.preventDefault();
      handleInterrupt();
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [handleInterrupt, isSessionActive]);

  async function handleStartSession() {
    if (isSessionBusy) {
      return;
    }

    // Stop any Snapshot Mode playback before opening the Live mic
    stopSnapshotSpeaking();

    setErrorMessage(null);
    setStatusNotice(null);
    setPermissionDenied(false);
    setIsMuted(false);
    setIsAuraSpeaking(false);
    setInterimUserText("");
    setInterimAuraText("");
    setMicState("requesting");

    const controller = new LiveSessionController({
      onStateChange: (nextState) => {
        if (!isMountedRef.current) {
          return;
        }
        setSessionState(nextState);

        if (
          nextState === "requesting_mic" ||
          nextState === "fetching_token" ||
          nextState === "connecting" ||
          nextState === "reconnecting"
        ) {
          setMicState("requesting");
        } else if (nextState === "connected") {
          setMicState(controller.isMuted ? "paused" : "active");
          playEarcon("success");
        } else if (nextState === "ended" || nextState === "idle" || nextState === "error") {
          setMicState("off");
        }
      },
      onSpeakingChange: (speaking) => {
        if (!isMountedRef.current) {
          return;
        }
        setIsAuraSpeaking(speaking);
      },
      onMicLevel: (rms) => {
        if (!isMountedRef.current) {
          return;
        }
        setMicLevel(rms);
      },
      onInterimInputTranscript: (text) => {
        if (!isMountedRef.current) {
          return;
        }
        setInterimUserText(text);
      },
      onUserTranscriptFinal: (text) => {
        if (!isMountedRef.current) {
          return;
        }
        setInterimUserText("");
        const lang = activeLanguageRef.current;
        const timestamp = new Date().toISOString();
        setLiveTranscript((prev) => [
          ...prev,
          {
            id: `${Date.now()}-u-${Math.random().toString(36).slice(2, 7)}`,
            role: "user",
            text,
            timestamp,
          },
        ]);
        addTurn({
          mode: "live",
          language: lang,
          role: "user",
          text,
        });

        const voiceCmd = detectCameraVoiceCommand(text);
        if (voiceCmd === "on") {
          void handleStartCamera("voice");
        } else if (voiceCmd === "pause") {
          handlePauseCamera();
        } else if (voiceCmd === "resume") {
          handleResumeCamera();
        } else if (voiceCmd === "off") {
          handleStopCamera();
        }
      },
      onOutputTranscriptChunk: (text) => {
        if (!isMountedRef.current) {
          return;
        }
        setInterimAuraText(text);
      },
      onOutputTurnComplete: (fullText, interrupted) => {
        if (!isMountedRef.current) {
          return;
        }
        setInterimAuraText("");
        const lang = activeLanguageRef.current;
        const timestamp = new Date().toISOString();
        const storedText = interrupted ? `${fullText} (interrupted)` : fullText;

        setLiveTranscript((prev) => [
          ...prev,
          {
            id: `${Date.now()}-a-${Math.random().toString(36).slice(2, 7)}`,
            role: "aura",
            text: fullText,
            interrupted,
            timestamp,
          },
        ]);
        addTurn({
          mode: "live",
          language: lang,
          role: "aura",
          text: storedText,
        });
      },
      onInterrupted: () => {
        if (!isMountedRef.current) {
          return;
        }
        setInterimAuraText("");
        setIsAuraSpeaking(false);
      },
      onError: (message, code) => {
        if (!isMountedRef.current) {
          return;
        }
        setErrorMessage(message);
        playEarcon("error");

        if (code === "PERMISSION_DENIED") {
          setPermissionDenied(true);
          setMicState("denied");
        } else if (code === "NO_MICROPHONE" || code === "UNSUPPORTED_BROWSER") {
          setMicState("unavailable");
        } else {
          setMicState("off");
        }
        announce(`Live Companion error: ${message}`);
      },
      onSessionClosed: () => {
        if (!isMountedRef.current) {
          return;
        }
        if (controllerRef.current === controller) {
          controllerRef.current = null;
        }
        setIsMuted(false);
        setIsAuraSpeaking(false);
        setMicLevel(0);
      },
    });

    controllerRef.current = controller;
    await controller.start(settings.language);
  }

  function handleToggleMute() {
    const controller = controllerRef.current;
    if (!controller || !isSessionActive) {
      return;
    }
    const nextMuted = !isMuted;
    controller.setMuted(nextMuted);
    setIsMuted(nextMuted);
    setMicState(nextMuted ? "paused" : "active");
    if (nextMuted) {
      setMicLevel(0);
    }
    setStatusNotice(
      nextMuted
        ? "Microphone muted. Audio is not being transmitted."
        : "Microphone unmuted. Listening again."
    );
  }

  const langMeta = AURA_LANGUAGES[settings.language];
  const statusInfo = STATUS_META[uiStatus];
  const micBarPercent = isMuted
    ? 0
    : Math.min(100, Math.round(micLevel * 280));

  return (
    <div className="live-workspace">
      {!backendHealth?.geminiConfigured && backendHealth !== null && (
        <div role="alert" className="alert-banner alert-warning">
          <AlertTriangle size={20} aria-hidden="true" />
          <div>
            <strong>Gemini API Key Not Configured:</strong> Set{" "}
            <code>GEMINI_API_KEY</code> in <code>server/.env</code> and restart
            the backend before starting a Live Companion session.
          </div>
        </div>
      )}

      <section aria-labelledby="live-companion-heading" className="aura-card">
        <div className="panel-header-row">
          <div>
            <h2 id="live-companion-heading">AURA Live Companion</h2>
            <p className="muted-text">
              Two-way voice conversation powered by Gemini Live (
              <code>{backendHealth?.liveModel ?? "gemini-3.8-live"}</code>).
            </p>
          </div>

          <div className="live-header-badges">
            <span className="stage-badge">
              <Languages size={16} aria-hidden="true" />
              {langMeta.nativeName} ({langMeta.englishName})
            </span>

            <span
              className={`live-status-badge live-status-${uiStatus}`}
              role="status"
            >
              {uiStatus === "connecting" || uiStatus === "reconnecting" ? (
                <Loader2 className="spin" size={16} aria-hidden="true" />
              ) : (
                <Radio size={16} aria-hidden="true" />
              )}
              <span>{statusInfo.label}</span>
            </span>
          </div>
        </div>

        <p className="live-status-description">{statusInfo.description}</p>

        {/* Subtle visual mic activity meter when listening */}
        <div className="live-meter-row" aria-hidden="true">
          <span className="meter-label">
            {isAuraSpeaking
              ? "AURA audio output"
              : isSessionActive && !isMuted
              ? "Microphone input level"
              : "Microphone idle"}
          </span>
          <div className="live-meter-track">
            <div
              className={`live-meter-fill ${
                isAuraSpeaking ? "meter-speaking" : ""
              }`}
              style={{
                width: `${isAuraSpeaking ? 75 : micBarPercent}%`,
              }}
            />
          </div>
        </div>

        {/* Accessible primary session & interruption controls */}
        <div className="live-controls-grid">
          {!isSessionBusy ? (
            <button
              type="button"
              className="btn btn-primary btn-wide"
              onClick={() => void handleStartSession()}
            >
              <Mic size={20} aria-hidden="true" />
              Start Live Session ({langMeta.nativeName})
            </button>
          ) : (
            <>
              <button
                type="button"
                className={`btn ${isMuted ? "btn-warning" : "btn-secondary"}`}
                disabled={!isSessionActive}
                aria-pressed={isMuted}
                onClick={handleToggleMute}
              >
                {isMuted ? (
                  <>
                    <Mic size={20} aria-hidden="true" />
                    Unmute Microphone
                  </>
                ) : (
                  <>
                    <MicOff size={20} aria-hidden="true" />
                    Mute Microphone
                  </>
                )}
              </button>

              <button
                type="button"
                className="btn btn-warning"
                disabled={!isSessionActive || (!isAuraSpeaking && !interimAuraText)}
                onClick={handleInterrupt}
              >
                <Square size={18} aria-hidden="true" />
                Interrupt AURA (Esc)
              </button>

              <button
                type="button"
                className="btn btn-danger-outline"
                onClick={() => void handleEndSession()}
              >
                <PhoneOff size={20} aria-hidden="true" />
                End Session
              </button>
            </>
          )}
        </div>

        <p className="live-tip">
          <Headphones size={16} aria-hidden="true" />
          <span>
            Headphones are recommended so AURA&apos;s voice does not echo back
            into your microphone. Switch languages anytime in the header or
            Settings without ending your conversation.
          </span>
        </p>

        {statusNotice && (
          <div role="status" className="alert-banner alert-info">
            <Volume2 size={18} aria-hidden="true" />
            <span>{statusNotice}</span>
          </div>
        )}

        {errorMessage && (
          <div role="alert" className="alert-banner alert-error">
            <AlertTriangle size={20} aria-hidden="true" />
            <div className="error-banner-content">
              <span>{errorMessage}</span>
              {!isSessionBusy && (
                <button
                  type="button"
                  className="btn btn-small btn-secondary"
                  onClick={() => void handleStartSession()}
                >
                  Retry Session
                </button>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Live Camera Sharing Panel (Independent of Microphone) */}
      <section aria-labelledby="live-camera-heading" className="aura-card">
        <div className="panel-header-row">
          <div>
            <h2 id="live-camera-heading">Live Camera Sharing</h2>
            <p className="muted-text">
              {CAMERA_STATUS_META[cameraStatus].description}
            </p>
          </div>

          <span
            className={`live-status-badge camera-status-${cameraStatus}`}
            role="status"
          >
            {cameraStatus === "requesting" ? (
              <Loader2 className="spin" size={16} aria-hidden="true" />
            ) : cameraStatus === "off" || cameraStatus === "error" ? (
              <CameraOff size={16} aria-hidden="true" />
            ) : (
              <Video size={16} aria-hidden="true" />
            )}
            <span>{CAMERA_STATUS_META[cameraStatus].label}</span>
          </span>
        </div>

        <div className="live-camera-toolbar">
          <div className="live-controls-grid">
            {cameraStatus === "off" || cameraStatus === "error" ? (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void handleStartCamera("button")}
              >
                <Camera size={20} aria-hidden="true" />
                {cameraStatus === "error" ? "Retry Camera ON" : "Turn Camera ON"}
              </button>
            ) : (
              <>
                {cameraStatus === "paused" ? (
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={handleResumeCamera}
                  >
                    <Play size={20} aria-hidden="true" />
                    Resume Camera
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={cameraStatus !== "active"}
                    onClick={handlePauseCamera}
                  >
                    <Pause size={20} aria-hidden="true" />
                    Pause Camera
                  </button>
                )}

                <button
                  type="button"
                  className="btn btn-danger-outline"
                  onClick={() => handleStopCamera()}
                >
                  <CameraOff size={20} aria-hidden="true" />
                  Turn Camera OFF
                </button>
              </>
            )}
          </div>

          <div className="camera-fps-control">
            <label htmlFor="live-camera-fps" className="setting-label">
              Frame Rate
            </label>
            <select
              id="live-camera-fps"
              value={frameIntervalMs}
              onChange={(e) => {
                const nextMs = Number(e.target.value);
                frameIntervalMsRef.current = nextMs;
                setFrameIntervalMs(nextMs);
                cameraStreamerRef.current?.setFrameInterval(nextMs);
              }}
            >
              <option value={2000}>0.5 FPS (Every 2s)</option>
              <option value={1000}>1 FPS (Default)</option>
              <option value={500}>2 FPS (Faster)</option>
            </select>
          </div>
        </div>

        {cameraError && (
          <div role="alert" className="alert-banner alert-error">
            <AlertTriangle size={20} aria-hidden="true" />
            <span>{cameraError}</span>
          </div>
        )}

        {(cameraStatus === "active" || cameraStatus === "paused") && (
          <div className="live-camera-preview-wrap">
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              aria-label="Live Companion camera preview"
              className={`live-camera-preview ${
                cameraStatus === "paused" ? "video-paused" : ""
              }`}
            />
            {cameraStatus === "paused" && (
              <div className="live-camera-paused-banner">
                Camera Paused — No frames are being sent to AURA
              </div>
            )}
            <div className="live-camera-meta">
              <span>
                {isSessionActive && cameraStatus === "active"
                  ? `Streaming JPEG frames (~${(1000 / frameIntervalMs).toFixed(
                      1
                    )} FPS) • Frames sent this camera run: ${framesSent}`
                  : cameraStatus === "paused"
                  ? "Paused — voice conversation continues"
                  : "Camera preview ready — start Live Session to stream frames to AURA"}
              </span>
            </div>
          </div>
        )}

        <p className="safety-disclaimer">
          <ShieldAlert size={16} aria-hidden="true" />{" "}
          <strong>Safety &amp; Privacy Notice:</strong> Frames are sent
          transiently only while Camera Active and are never saved. AURA&apos;s
          visual descriptions can be wrong and never guarantee a route is safe or
          obstacle-free—AURA is an assistive companion, not a replacement for a
          white cane or guide dog.
        </p>
      </section>

      {/* Live Transcriptions */}
      <section aria-labelledby="live-transcript-heading" className="aura-card">
        <div className="panel-header-row">
          <div>
            <h2 id="live-transcript-heading">Live Voice Transcript</h2>
            <p className="muted-text">
              Completed turns are automatically saved to the shared Session
              Conversation Log below.
            </p>
          </div>
        </div>

        <div
          className="live-transcript-scroll"
          role="region"
          aria-label="Live conversation transcript"
          tabIndex={0}
        >
          {liveTranscript.length === 0 &&
          !interimUserText &&
          !interimAuraText ? (
            <p className="muted-text">
              {isSessionActive
                ? "Connected. Start speaking—your recognized speech and AURA's replies will appear here."
                : "No Live turns in this session yet."}
            </p>
          ) : (
            <ol className="history-list">
              {liveTranscript.map((item) => (
                <li
                  key={item.id}
                  className={`history-item history-${item.role}`}
                >
                  <div className="history-meta">
                    <span className="role-badge">
                      {item.role === "aura" ? "AURA" : "You"}
                      {item.interrupted ? " • Interrupted" : ""}
                    </span>
                    <time dateTime={item.timestamp}>
                      {new Date(item.timestamp).toLocaleTimeString([], {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </time>
                  </div>
                  <p className="history-text">{item.text}</p>
                </li>
              ))}

              {interimUserText && (
                <li className="history-item history-user history-interim">
                  <div className="history-meta">
                    <span className="role-badge">You • Speaking...</span>
                  </div>
                  <p className="history-text">{interimUserText}</p>
                </li>
              )}

              {interimAuraText && (
                <li className="history-item history-aura history-interim">
                  <div className="history-meta">
                    <span className="role-badge">AURA • Responding...</span>
                  </div>
                  <p className="history-text">{interimAuraText}</p>
                </li>
              )}
            </ol>
          )}
          <div ref={transcriptEndRef} />
        </div>
      </section>
    </div>
  );
}

export default LiveCompanion;
