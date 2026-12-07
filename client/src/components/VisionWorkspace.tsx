import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Compass,
  Copy,
  Eye,
  FileText,
  HelpCircle,
  Loader2,
  MessageSquare,
  Mic,
  Pause,
  Play,
  Send,
  Square,
  Trash2,
  Upload,
  Volume2,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type FormEvent,
} from "react";
import {
  AURA_LANGUAGES,
  type ApiErrorResponse,
  type SnapshotAnalyzeRequest,
  type SnapshotAnalyzeResponse,
  type VisionAskHistoryTurn,
  type VisionTaskMode,
} from "@shared/types";
import { useAura } from "../context/AuraContext";
import { apiUrl } from "../lib/api";

interface LoadedImage {
  dataUrl: string;
  base64: string;
  mimeType: "image/jpeg" | "image/png" | "image/webp";
  sourceLabel: string;
}

interface SpeechRecognitionInstance {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: SpeechRecognitionResultEventLike) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

interface SpeechRecognitionResultEventLike {
  results: ArrayLike<ArrayLike<{ transcript: string }>>;
}

function getSpeechRecognitionConstructor():
  | (new () => SpeechRecognitionInstance)
  | undefined {
  if (typeof window === "undefined") {
    return undefined;
  }
  const win = window as unknown as {
    SpeechRecognition?: new () => SpeechRecognitionInstance;
    webkitSpeechRecognition?: new () => SpeechRecognitionInstance;
  };
  return win.SpeechRecognition || win.webkitSpeechRecognition;
}

const MAX_IMAGE_DIMENSION = 1600;

async function fileToLoadedImage(file: File): Promise<LoadedImage> {
  const allowedTypes = new Set(["image/jpeg", "image/png", "image/webp"]);
  if (!allowedTypes.has(file.type)) {
    throw new Error(
      "Unsupported file type. Please choose a JPEG, PNG, or WebP image."
    );
  }

  const rawDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        resolve(reader.result);
      } else {
        reject(new Error("Could not read image file."));
      }
    };
    reader.onerror = () => reject(new Error("Failed to read image file."));
    reader.readAsDataURL(file);
  });

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error("Invalid or corrupted image file."));
    el.src = rawDataUrl;
  });

  const longest = Math.max(img.width, img.height);
  if (longest <= MAX_IMAGE_DIMENSION) {
    const base64 = rawDataUrl.split(",")[1] ?? "";
    return {
      dataUrl: rawDataUrl,
      base64,
      mimeType: file.type as LoadedImage["mimeType"],
      sourceLabel: `Uploaded: ${file.name}`,
    };
  }

  const scale = MAX_IMAGE_DIMENSION / longest;
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(img.width * scale);
  canvas.height = Math.round(img.height * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Unable to initialize image canvas.");
  }
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

  const outputMime: LoadedImage["mimeType"] =
    file.type === "image/png" ? "image/png" : "image/jpeg";
  const resizedDataUrl = canvas.toDataURL(outputMime, 0.9);
  const base64 = resizedDataUrl.split(",")[1] ?? "";

  return {
    dataUrl: resizedDataUrl,
    base64,
    mimeType: outputMime,
    sourceLabel: `Uploaded (resized): ${file.name}`,
  };
}

export function VisionWorkspace({
  registerStopCamera,
}: {
  registerStopCamera: (fn: () => void) => void;
}) {
  const {
    settings,
    cameraState,
    setCameraState,
    addTurn,
    speakText,
    stopSpeaking,
    isSpeaking,
    playEarcon,
    announce,
    backendHealth,
    speechError,
    speechNotice,
  } = useAura();

  const [image, setImage] = useState<LoadedImage | null>(null);
  const [taskMode, setTaskMode] = useState<VisionTaskMode>("explore");
  const [question, setQuestion] = useState("");
  const [askHistory, setAskHistory] = useState<VisionAskHistoryTurn[]>([]);
  const [analysis, setAnalysis] = useState<SnapshotAnalyzeResponse | null>(
    null
  );
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [lastFailedRequest, setLastFailedRequest] = useState<{
    mode: VisionTaskMode;
    prompt?: string;
  } | null>(null);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [copiedText, setCopiedText] = useState(false);
  const [isDictating, setIsDictating] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const isAnalyzingRef = useRef(false);
  const analyzeAbortRef = useRef<AbortController | null>(null);

  const speechDictationSupported = Boolean(getSpeechRecognitionConstructor());

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraState("off");
    setCameraError(null);
    announce("Camera stopped.");
  }, [announce, setCameraState]);

  useEffect(() => {
    registerStopCamera(stopCamera);
  }, [registerStopCamera, stopCamera]);

  useEffect(() => {
    return () => {
      if (streamRef.current) {
        for (const track of streamRef.current.getTracks()) {
          track.stop();
        }
        streamRef.current = null;
      }
      if (recognitionRef.current) {
        recognitionRef.current.stop();
      }
      if (analyzeAbortRef.current) {
        analyzeAbortRef.current.abort();
      }
    };
  }, []);

  useEffect(() => {
    if (
      (cameraState === "active" || cameraState === "paused") &&
      videoRef.current &&
      streamRef.current
    ) {
      videoRef.current.srcObject = streamRef.current;
    }
  }, [cameraState]);

  async function startCamera() {
    setCameraError(null);

    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices?.getUserMedia
    ) {
      setCameraState("unavailable");
      setCameraError(
        "Camera access is not supported in this browser or context. Try image upload instead."
      );
      return;
    }

    setCameraState("requesting");
    announce("Requesting camera permission.");

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: "environment" },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });

      streamRef.current = stream;
      setCameraState("active");
      announce("Camera is now active. You can capture a snapshot.");
    } catch (err) {
      const domErr = err as { name?: string; message?: string };
      if (
        domErr.name === "NotAllowedError" ||
        domErr.name === "PermissionDeniedError"
      ) {
        setCameraState("denied");
        setCameraError(
          "Camera permission was denied. Allow camera access in your browser site settings, or upload an image file below."
        );
      } else if (
        domErr.name === "NotFoundError" ||
        domErr.name === "DevicesNotFoundError"
      ) {
        setCameraState("unavailable");
        setCameraError(
          "No camera was detected on this device. You can upload an image file instead."
        );
      } else {
        setCameraState("unavailable");
        setCameraError(
          domErr.message || "Unable to start camera. Try uploading an image."
        );
      }
      playEarcon("error");
    }
  }

  function togglePauseCamera() {
    if (!videoRef.current) {
      return;
    }

    if (cameraState === "active") {
      videoRef.current.pause();
      setCameraState("paused");
      announce("Camera preview paused.");
    } else if (cameraState === "paused") {
      void videoRef.current.play();
      setCameraState("active");
      announce("Camera preview resumed.");
    }
  }

  function captureFromCamera() {
    const video = videoRef.current;
    if (!video || video.videoWidth === 0 || video.videoHeight === 0) {
      setCameraError("Camera frame is not ready yet. Please wait a moment.");
      return;
    }

    const scale = Math.min(
      1,
      MAX_IMAGE_DIMENSION / Math.max(video.videoWidth, video.videoHeight)
    );
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);

    const ctx = canvas.getContext("2d");
    if (!ctx) {
      setCameraError("Unable to capture camera frame.");
      return;
    }

    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL("image/jpeg", 0.88);
    const base64 = dataUrl.split(",")[1] ?? "";

    setImage({
      dataUrl,
      base64,
      mimeType: "image/jpeg",
      sourceLabel: `Camera snapshot (${new Date().toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      })})`,
    });
    setAskHistory([]);
    setAnalysis(null);
    setErrorMessage(null);
    setLastFailedRequest(null);
    playEarcon("capture");
    announce(
      "Snapshot captured. Choose Explore, Read, or Ask and activate Analyze Image."
    );
  }

  async function handleFileSelect(file: File | undefined) {
    if (!file) {
      return;
    }
    setErrorMessage(null);
    try {
      const loaded = await fileToLoadedImage(file);
      setImage(loaded);
      setAskHistory([]);
      setAnalysis(null);
      playEarcon("capture");
      announce(`Loaded image ${file.name}. Ready to analyze.`);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Failed to load selected image.";
      setErrorMessage(msg);
      playEarcon("error");
    }
  }

  function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    void handleFileSelect(file);
    event.target.value = "";
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setIsDragging(false);
    const file = event.dataTransfer.files?.[0];
    void handleFileSelect(file);
  }

  function clearImageSession() {
    setImage(null);
    setAskHistory([]);
    setAnalysis(null);
    setQuestion("");
    setErrorMessage(null);
    setLastFailedRequest(null);
    stopSpeaking();
    announce("Image and follow-up context cleared from memory.");
  }

  function toggleDictation() {
    const SpeechRec = getSpeechRecognitionConstructor();
    if (!SpeechRec) {
      return;
    }

    if (isDictating && recognitionRef.current) {
      recognitionRef.current.stop();
      setIsDictating(false);
      return;
    }

    const recognition = new SpeechRec();
    recognition.lang = AURA_LANGUAGES[settings.language].bcp47;
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;

    recognition.onresult = (event) => {
      const transcript = event.results?.[0]?.[0]?.transcript?.trim();
      if (transcript) {
        setQuestion((prev) => (prev ? `${prev} ${transcript}` : transcript));
        announce(`Captured question: ${transcript}`);
      }
    };

    recognition.onerror = (event) => {
      setIsDictating(false);
      setErrorMessage(`Voice dictation error: ${event.error}`);
    };

    recognition.onend = () => {
      setIsDictating(false);
    };

    recognitionRef.current = recognition;
    setIsDictating(true);
    recognition.start();
    announce("Listening for your question.");
  }

  async function runAnalysis(
    overrideMode?: VisionTaskMode,
    overridePrompt?: string
  ) {
    if (isAnalyzingRef.current) {
      announce("An image analysis request is already running. Please wait.");
      return;
    }

    if (!image) {
      setErrorMessage("Please capture or upload an image first.");
      playEarcon("error");
      return;
    }

    const activeMode = overrideMode ?? taskMode;
    const trimmedQuestion = (overridePrompt ?? question).trim();

    if (activeMode === "ask" && !trimmedQuestion) {
      setErrorMessage(
        "Please enter or dictate a question about the image for Ask Mode."
      );
      playEarcon("error");
      return;
    }

    isAnalyzingRef.current = true;
    setIsAnalyzing(true);
    setErrorMessage(null);
    setLastFailedRequest(null);
    stopSpeaking();
    announce(
      `Analyzing image in ${activeMode} mode. This may take a few seconds if Gemini is busy.`
    );

    const controller = new AbortController();
    analyzeAbortRef.current = controller;
    let clientTimedOut = false;
    const timeoutId = window.setTimeout(() => {
      clientTimedOut = true;
      controller.abort();
    }, 85_000);

    const requestBody: SnapshotAnalyzeRequest = {
      imageBase64: image.base64,
      mimeType: image.mimeType,
      taskMode: activeMode,
      language: settings.language,
      prompt: trimmedQuestion || undefined,
      verbosity: settings.verbosity,
      honestyMode: settings.honestyMode,
      history: activeMode === "ask" ? askHistory : undefined,
    };

    try {
      const response = await fetch(apiUrl("/api/snapshot/analyze"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(requestBody),
        signal: controller.signal,
      });

      if (!response.ok) {
        const errData = (await response.json().catch(() => null)) as
          | ApiErrorResponse
          | null;
        throw new Error(
          errData?.error || `Analysis failed with HTTP ${response.status}`
        );
      }

      const result = (await response.json()) as SnapshotAnalyzeResponse;
      setAnalysis(result);
      playEarcon("success");

      const userLabel =
        activeMode === "explore"
          ? trimmedQuestion || "Explore surroundings"
          : activeMode === "read"
          ? trimmedQuestion || "Read visible text"
          : trimmedQuestion;

      addTurn({
        mode: "snapshot",
        taskMode: activeMode,
        language: result.language,
        role: "user",
        text: userLabel,
      });

      addTurn({
        mode: "snapshot",
        taskMode: activeMode,
        language: result.language,
        role: "aura",
        text: result.spokenText,
        analysis: result,
      });

      if (activeMode === "ask") {
        setAskHistory((prev) => [
          ...prev,
          { role: "user", text: trimmedQuestion },
          { role: "assistant", text: result.spokenText },
        ]);
        setQuestion("");
      }

      if (settings.autoSpeak) {
        void speakText(result.spokenText, result.language);
      } else if (settings.announceResponses) {
        announce(result.spokenText);
      }
    } catch (err) {
      const message = clientTimedOut
        ? "The request timed out while waiting for AURA Vision. Please check your connection and try again."
        : err instanceof Error
        ? err.message
        : "Unable to analyze image.";
      setErrorMessage(message);
      setLastFailedRequest({
        mode: activeMode,
        prompt: trimmedQuestion || undefined,
      });
      playEarcon("error");
      announce(`Error: ${message}`);
    } finally {
      window.clearTimeout(timeoutId);
      if (analyzeAbortRef.current === controller) {
        analyzeAbortRef.current = null;
      }
      isAnalyzingRef.current = false;
      setIsAnalyzing(false);
    }
  }

  function handleAskSubmit(event: FormEvent) {
    event.preventDefault();
    void runAnalysis("ask");
  }

  async function copyExtractedText() {
    if (!analysis || analysis.extractedText.length === 0) {
      return;
    }
    try {
      await navigator.clipboard.writeText(analysis.extractedText.join("\n"));
      setCopiedText(true);
      announce("Extracted text copied to clipboard.");
      window.setTimeout(() => setCopiedText(false), 2000);
    } catch {
      setErrorMessage("Could not copy text to clipboard.");
    }
  }

  return (
    <div className="vision-layout">
      {!backendHealth?.geminiConfigured && backendHealth !== null && (
        <div role="alert" className="alert-banner alert-warning">
          <AlertTriangle size={20} aria-hidden="true" />
          <div>
            <strong>Gemini API Key Not Configured:</strong> Set{" "}
            <code>GEMINI_API_KEY</code> in <code>server/.env</code> and restart
            the backend to run real AURA Vision analysis.
          </div>
        </div>
      )}

      {/* Step 1: Image Input (Camera + Upload) */}
      <section aria-labelledby="capture-heading" className="aura-card">
        <div className="panel-header-row">
          <div>
            <h2 id="capture-heading">1. Capture or Upload Image</h2>
            <p className="muted-text">
              Camera permission is requested only when you press Start Camera.
            </p>
          </div>
          {image && (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={clearImageSession}
            >
              <Trash2 size={16} aria-hidden="true" />
              Clear Image
            </button>
          )}
        </div>

        <div className="capture-controls">
          {cameraState === "off" ||
          cameraState === "denied" ||
          cameraState === "unavailable" ? (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void startCamera()}
            >
              <Camera size={20} aria-hidden="true" />
              Start Camera
            </button>
          ) : (
            <>
              <button
                type="button"
                className="btn btn-primary"
                onClick={captureFromCamera}
                disabled={cameraState !== "active"}
              >
                <Camera size={20} aria-hidden="true" />
                Capture Snapshot
              </button>

              <button
                type="button"
                className="btn btn-secondary"
                onClick={togglePauseCamera}
                disabled={cameraState === "requesting"}
              >
                {cameraState === "paused" ? (
                  <>
                    <Play size={18} aria-hidden="true" />
                    Resume Camera
                  </>
                ) : (
                  <>
                    <Pause size={18} aria-hidden="true" />
                    Pause Camera
                  </>
                )}
              </button>

              <button
                type="button"
                className="btn btn-danger-outline"
                onClick={stopCamera}
              >
                <Square size={16} aria-hidden="true" />
                Stop Camera
              </button>
            </>
          )}

          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => fileInputRef.current?.click()}
          >
            <Upload size={18} aria-hidden="true" />
            Upload Image
          </button>

          <input
            ref={fileInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="sr-only"
            aria-label="Upload an image file (JPEG, PNG, or WebP)"
            onChange={handleFileChange}
          />
        </div>

        {cameraError && (
          <p role="alert" className="alert-banner alert-error">
            <AlertTriangle size={18} aria-hidden="true" />
            <span>{cameraError}</span>
          </p>
        )}

        <div className="media-grid">
          {(cameraState === "active" ||
            cameraState === "paused" ||
            cameraState === "requesting") && (
            <div className="media-frame">
              <div className="frame-label">
                Live Camera Preview ({cameraState === "paused" ? "Paused" : "Active"})
              </div>
              {cameraState === "requesting" ? (
                <div className="frame-placeholder">
                  <Loader2 className="spin" size={28} aria-hidden="true" />
                  <span>Waiting for camera permission...</span>
                </div>
              ) : (
                <video
                  ref={videoRef}
                  autoPlay
                  playsInline
                  muted
                  aria-label="Live camera preview"
                  className={
                    cameraState === "paused" ? "video-paused" : undefined
                  }
                />
              )}
            </div>
          )}

          <div
            className={`media-frame drop-zone ${
              isDragging ? "drop-zone-active" : ""
            }`}
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleDrop}
          >
            <div className="frame-label">
              {image ? image.sourceLabel : "Selected Snapshot"}
            </div>
            {image ? (
              <img
                src={image.dataUrl}
                alt="Selected snapshot ready for AURA Vision analysis"
                className="snapshot-preview"
              />
            ) : (
              <div className="frame-placeholder">
                <Eye size={32} aria-hidden="true" />
                <p>
                  No image loaded yet. Use <strong>Start Camera</strong> or{" "}
                  <strong>Upload Image</strong> (or drag and drop a JPEG/PNG/WebP
                  file here).
                </p>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Step 2: Choose Vision Mode & Analyze */}
      <section aria-labelledby="mode-heading" className="aura-card">
        <h2 id="mode-heading">2. Choose Vision Mode</h2>

        <div
          role="radiogroup"
          aria-label="AURA Vision analysis mode"
          className="mode-cards"
        >
          <button
            type="button"
            role="radio"
            aria-checked={taskMode === "explore"}
            disabled={isAnalyzing}
            className={`mode-tile ${taskMode === "explore" ? "mode-active" : ""}`}
            onClick={() => {
              setTaskMode("explore");
              announce("Explore Mode selected. Describes surroundings.");
            }}
          >
            <Compass size={22} aria-hidden="true" />
            <span>
              <strong>Explore Mode</strong>
              <small>Describe surroundings, layout, and visible objects</small>
            </span>
          </button>

          <button
            type="button"
            role="radio"
            aria-checked={taskMode === "read"}
            disabled={isAnalyzing}
            className={`mode-tile ${taskMode === "read" ? "mode-active" : ""}`}
            onClick={() => {
              setTaskMode("read");
              announce("Read Mode selected. Extracts visible text.");
            }}
          >
            <FileText size={22} aria-hidden="true" />
            <span>
              <strong>Read Mode</strong>
              <small>Extract signs, labels, documents, and printed text</small>
            </span>
          </button>

          <button
            type="button"
            role="radio"
            aria-checked={taskMode === "ask"}
            disabled={isAnalyzing}
            className={`mode-tile ${taskMode === "ask" ? "mode-active" : ""}`}
            onClick={() => {
              setTaskMode("ask");
              announce(
                "Ask Mode selected. Ask follow-up questions about this image."
              );
            }}
          >
            <HelpCircle size={22} aria-hidden="true" />
            <span>
              <strong>Ask Mode</strong>
              <small>Ask specific or follow-up questions on this image</small>
            </span>
          </button>
        </div>

        {taskMode !== "ask" ? (
          <div className="action-row">
            <button
              type="button"
              className="btn btn-primary btn-wide"
              disabled={!image || isAnalyzing}
              aria-busy={isAnalyzing}
              onClick={() => void runAnalysis(taskMode)}
            >
              {isAnalyzing ? (
                <>
                  <Loader2 className="spin" size={20} aria-hidden="true" />
                  Analyzing Image...
                </>
              ) : taskMode === "explore" ? (
                <>
                  <Compass size={20} aria-hidden="true" />
                  Explore Surroundings
                </>
              ) : (
                <>
                  <FileText size={20} aria-hidden="true" />
                  Read Visible Text
                </>
              )}
            </button>
          </div>
        ) : (
          <form onSubmit={handleAskSubmit} className="ask-form">
            <label htmlFor="ask-input" className="setting-label">
              Ask a question about the current image
              {askHistory.length > 0 &&
                ` (${askHistory.length / 2} prior turn${
                  askHistory.length / 2 === 1 ? "" : "s"
                } retained in memory)`}
            </label>

            <div className="ask-input-row">
              <input
                id="ask-input"
                type="text"
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                placeholder="e.g., What does the label on the bottle say?"
                disabled={isAnalyzing}
              />

              {speechDictationSupported && (
                <button
                  type="button"
                  disabled={isAnalyzing}
                  className={`btn ${
                    isDictating ? "btn-warning" : "btn-secondary"
                  }`}
                  onClick={toggleDictation}
                  aria-pressed={isDictating}
                >
                  <Mic size={18} aria-hidden="true" />
                  {isDictating ? "Stop Mic" : "Dictate"}
                </button>
              )}

              <button
                type="submit"
                className="btn btn-primary"
                disabled={!image || isAnalyzing || !question.trim()}
                aria-busy={isAnalyzing}
              >
                {isAnalyzing ? (
                  <>
                    <Loader2 className="spin" size={18} aria-hidden="true" />
                    Asking...
                  </>
                ) : (
                  <>
                    <Send size={18} aria-hidden="true" />
                    Ask AURA
                  </>
                )}
              </button>
            </div>

            <div className="quick-prompts" aria-label="Suggested questions">
              {[
                "What objects are closest to me?",
                "Read any labels or numbers shown.",
                "Describe what is on the left and right.",
              ].map((suggestion) => (
                <button
                  key={suggestion}
                  type="button"
                  className="btn btn-small btn-secondary"
                  disabled={!image || isAnalyzing}
                  onClick={() => {
                    setQuestion(suggestion);
                    void runAnalysis("ask", suggestion);
                  }}
                >
                  <MessageSquare size={14} aria-hidden="true" />
                  {suggestion}
                </button>
              ))}
            </div>
          </form>
        )}

        {errorMessage && (
          <div role="alert" className="alert-banner alert-error">
            <AlertTriangle size={20} aria-hidden="true" />
            <div className="error-banner-content">
              <span>{errorMessage}</span>
              {lastFailedRequest && image && (
                <button
                  type="button"
                  className="btn btn-small btn-secondary"
                  disabled={isAnalyzing}
                  onClick={() =>
                    void runAnalysis(
                      lastFailedRequest.mode,
                      lastFailedRequest.prompt
                    )
                  }
                >
                  Try Again
                </button>
              )}
            </div>
          </div>
        )}

        {speechNotice && (
          <div role="status" className="alert-banner alert-info">
            <Volume2 size={20} aria-hidden="true" />
            <span>{speechNotice}</span>
          </div>
        )}

        {speechError && (
          <div role="alert" className="alert-banner alert-warning">
            <AlertTriangle size={20} aria-hidden="true" />
            <span>{speechError}</span>
          </div>
        )}
      </section>

      {/* Step 3: Structured Honesty Mode Output */}
      <section
        aria-labelledby="result-heading"
        aria-busy={isAnalyzing}
        className="aura-card"
      >
        <div className="panel-header-row">
          <div>
            <h2 id="result-heading">3. AURA Analysis</h2>
            <p className="muted-text">
              {settings.honestyMode
                ? "Honesty Mode active: directly visible details are separated from uncertain or out-of-frame details."
                : "Structured visual interpretation."}
            </p>
          </div>

          {analysis && (
            <div className="result-speech-actions">
              <button
                type="button"
                className="btn btn-primary"
                onClick={() =>
                  void speakText(analysis.spokenText, analysis.language)
                }
              >
                <Volume2 size={18} aria-hidden="true" />
                {isSpeaking
                  ? `Replay (${AURA_LANGUAGES[analysis.language].nativeName})`
                  : `Speak (${AURA_LANGUAGES[analysis.language].nativeName})`}
              </button>
            </div>
          )}
        </div>

        {isAnalyzing && (
          <div role="status" className="loading-panel">
            <Loader2 className="spin" size={26} aria-hidden="true" />
            <span>Analyzing image with Gemini Vision...</span>
          </div>
        )}

        {!isAnalyzing && !analysis && (
          <p className="muted-text">
            Analysis results will appear here once you run Explore, Read, or Ask
            Mode on an image.
          </p>
        )}

        {!isAnalyzing && analysis && (
          <div className="analysis-output">
            <div className="spoken-summary-box">
              <div className="panel-header-row">
                <div className="section-label">
                  Spoken Answer ({AURA_LANGUAGES[analysis.language].nativeName})
                </div>
                <span className="muted-text">
                  Model: <code>{analysis.model}</code>
                  {backendHealth?.visionModel &&
                    analysis.model !== backendHealth.visionModel &&
                    ` (fallback from ${backendHealth.visionModel})`}
                </span>
              </div>
              <p className="spoken-lead">{analysis.spokenText}</p>
            </div>

            {analysis.extractedText.length > 0 && (
              <div className="detail-block detail-text">
                <div className="panel-header-row">
                  <h3>
                    <FileText size={18} aria-hidden="true" /> Extracted Text
                    (Original)
                  </h3>
                  <button
                    type="button"
                    className="btn btn-small btn-secondary"
                    onClick={() => void copyExtractedText()}
                  >
                    <Copy size={14} aria-hidden="true" />
                    {copiedText ? "Copied" : "Copy Text"}
                  </button>
                </div>
                <pre className="ocr-box">
                  {analysis.extractedText.join("\n")}
                </pre>
                {analysis.translatedTextSummary && (
                  <p className="translated-summary">
                    <strong>
                      {AURA_LANGUAGES[analysis.language].nativeName}{" "}
                      Explanation / Translation:
                    </strong>{" "}
                    {analysis.translatedTextSummary}
                  </p>
                )}
              </div>
            )}

            <div className="honesty-grid">
              <div className="detail-block detail-observed">
                <h3>
                  <CheckCircle2 size={18} aria-hidden="true" /> Visible
                  Observations
                </h3>
                {analysis.visibleObservations.length > 0 ? (
                  <ul>
                    {analysis.visibleObservations.map((item, idx) => (
                      <li key={idx}>{item}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="muted-text">No specific items listed.</p>
                )}
              </div>

              <div className="detail-block detail-uncertain">
                <h3>
                  <HelpCircle size={18} aria-hidden="true" /> Uncertain or
                  Unknown
                </h3>
                {analysis.uncertainOrUnknown.length > 0 ? (
                  <ul>
                    {analysis.uncertainOrUnknown.map((item, idx) => (
                      <li key={idx}>{item}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="muted-text">
                    Nothing flagged as ambiguous inside the visible frame.
                  </p>
                )}
              </div>
            </div>

            {analysis.potentialObstacles.length > 0 && (
              <div className="detail-block detail-obstacles">
                <h3>
                  <AlertTriangle size={18} aria-hidden="true" /> Potential
                  Obstacles Visible
                </h3>
                <ul>
                  {analysis.potentialObstacles.map((item, idx) => (
                    <li key={idx}>{item}</li>
                  ))}
                </ul>
              </div>
            )}

            <p className="safety-disclaimer">
              <strong>Camera View Boundary:</strong> {analysis.safetyNote}
            </p>
          </div>
        )}
      </section>
    </div>
  );
}
