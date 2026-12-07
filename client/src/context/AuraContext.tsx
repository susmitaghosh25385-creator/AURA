import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  AURA_LANGUAGES,
  type AccessibilitySettings,
  type AssistanceMode,
  type AuraLanguage,
  type ConversationTurn,
  type HardwarePermissionState,
  type HealthCheckResponse,
  type SnapshotSpeakResponse,
} from "@shared/types";
import { apiUrl } from "../lib/api";

const DEFAULT_SETTINGS: AccessibilitySettings = {
  language: "en",
  verbosity: "concise",
  honestyMode: true,
  autoSpeak: true,
  speechRate: 1.0,
  speechEngine: "browser",
  highContrast: true,
  largeControls: true,
  earcons: true,
  announceResponses: true,
};

type EarconKind = "capture" | "success" | "error" | "stop";

interface AuraContextValue {
  activeExperience: AssistanceMode;
  setActiveExperience: (mode: AssistanceMode) => void;
  settings: AccessibilitySettings;
  updateSettings: (patch: Partial<AccessibilitySettings>) => void;
  browserVoicesByLang: Record<AuraLanguage, number>;
  cameraState: HardwarePermissionState;
  setCameraState: (state: HardwarePermissionState) => void;
  micState: HardwarePermissionState;
  setMicState: (state: HardwarePermissionState) => void;
  turns: ConversationTurn[];
  addTurn: (turn: Omit<ConversationTurn, "id" | "timestamp">) => void;
  clearTurns: () => void;
  isSpeaking: boolean;
  isSynthesizingSpeech: boolean;
  speechError: string | null;
  speechNotice: string | null;
  speakText: (text: string, language?: AuraLanguage) => Promise<void>;
  stopSpeaking: () => void;
  playEarcon: (kind: EarconKind) => void;
  backendHealth: HealthCheckResponse | null;
  backendError: string | null;
  refreshBackendHealth: () => Promise<void>;
  liveAnnouncement: string;
  announce: (message: string) => void;
}

const AuraContext = createContext<AuraContextValue | null>(null);

function findMatchingBrowserVoice(
  voices: SpeechSynthesisVoice[],
  language: AuraLanguage
): SpeechSynthesisVoice | undefined {
  const targetPrefix = language.toLowerCase();
  const targetBcp47 = AURA_LANGUAGES[language].bcp47.toLowerCase();

  return (
    voices.find((v) => v.lang.toLowerCase() === targetBcp47) ??
    voices.find((v) => v.lang.toLowerCase().startsWith(`${targetPrefix}-`)) ??
    voices.find((v) => v.lang.toLowerCase() === targetPrefix)
  );
}

export function AuraProvider({ children }: { children: ReactNode }) {
  const [activeExperience, setActiveExperience] =
    useState<AssistanceMode>("snapshot");
  const [settings, setSettings] =
    useState<AccessibilitySettings>(DEFAULT_SETTINGS);
  const [browserVoices, setBrowserVoices] = useState<SpeechSynthesisVoice[]>(
    []
  );
  const [cameraState, setCameraState] =
    useState<HardwarePermissionState>("off");
  const [micState, setMicState] = useState<HardwarePermissionState>("off");
  const [turns, setTurns] = useState<ConversationTurn[]>([]);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isSynthesizingSpeech, setIsSynthesizingSpeech] = useState(false);
  const [speechError, setSpeechError] = useState<string | null>(null);
  const [speechNotice, setSpeechNotice] = useState<string | null>(null);
  const [backendHealth, setBackendHealth] =
    useState<HealthCheckResponse | null>(null);
  const [backendError, setBackendError] = useState<string | null>(null);
  const [liveAnnouncement, setLiveAnnouncement] = useState("");

  const audioElementRef = useRef<HTMLAudioElement | null>(null);
  const audioObjectUrlRef = useRef<string | null>(null);
  const earconCtxRef = useRef<AudioContext | null>(null);
  const ttsAbortRef = useRef<AbortController | null>(null);

  const announce = useCallback((message: string) => {
    setLiveAnnouncement("");
    window.setTimeout(() => {
      setLiveAnnouncement(message);
    }, 30);
  }, []);

  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.lang = AURA_LANGUAGES[settings.language].bcp47;
    }
  }, [settings.language]);

  useEffect(() => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) {
      return;
    }

    function loadVoices() {
      const voices = window.speechSynthesis.getVoices();
      setBrowserVoices(voices);
    }

    loadVoices();
    window.speechSynthesis.addEventListener("voiceschanged", loadVoices);
    return () => {
      window.speechSynthesis.removeEventListener("voiceschanged", loadVoices);
    };
  }, []);

  const browserVoicesByLang: Record<AuraLanguage, number> = {
    en: browserVoices.filter((v) => v.lang.toLowerCase().startsWith("en"))
      .length,
    hi: browserVoices.filter((v) => v.lang.toLowerCase().startsWith("hi"))
      .length,
    bn: browserVoices.filter((v) => v.lang.toLowerCase().startsWith("bn"))
      .length,
  };

  const playEarcon = useCallback(
    (kind: EarconKind) => {
      if (!settings.earcons || typeof window === "undefined") {
        return;
      }

      try {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext })
            .webkitAudioContext;
        if (!AudioCtx) {
          return;
        }
        if (!earconCtxRef.current) {
          earconCtxRef.current = new AudioCtx();
        }
        const ctx = earconCtxRef.current;
        if (ctx.state === "suspended") {
          void ctx.resume();
        }

        const now = ctx.currentTime;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.connect(gain);
        gain.connect(ctx.destination);

        const profiles: Record<
          EarconKind,
          { freq1: number; freq2: number; duration: number }
        > = {
          capture: { freq1: 660, freq2: 880, duration: 0.12 },
          success: { freq1: 523.25, freq2: 659.25, duration: 0.16 },
          error: { freq1: 310, freq2: 220, duration: 0.22 },
          stop: { freq1: 440, freq2: 330, duration: 0.14 },
        };

        const profile = profiles[kind];
        osc.type = "sine";
        osc.frequency.setValueAtTime(profile.freq1, now);
        osc.frequency.linearRampToValueAtTime(
          profile.freq2,
          now + profile.duration * 0.6
        );
        gain.gain.setValueAtTime(0.08, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + profile.duration);

        osc.start(now);
        osc.stop(now + profile.duration);
      } catch {
        // Earcons are non-critical cues; ignore if audio output is blocked.
      }
    },
    [settings.earcons]
  );

  const stopSpeaking = useCallback(() => {
    if (ttsAbortRef.current) {
      ttsAbortRef.current.abort();
      ttsAbortRef.current = null;
    }
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    if (audioElementRef.current) {
      audioElementRef.current.pause();
      audioElementRef.current.currentTime = 0;
      audioElementRef.current = null;
    }
    if (audioObjectUrlRef.current) {
      URL.revokeObjectURL(audioObjectUrlRef.current);
      audioObjectUrlRef.current = null;
    }
    setIsSpeaking(false);
    setIsSynthesizingSpeech(false);
  }, []);

  const speakWithGeminiTts = useCallback(
    async (cleaned: string, targetLanguage: AuraLanguage) => {
      const langMeta = AURA_LANGUAGES[targetLanguage];
      const controller = new AbortController();
      ttsAbortRef.current = controller;
      let timedOut = false;
      const timer = window.setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, 85_000);

      setIsSynthesizingSpeech(true);
      try {
        const response = await fetch(apiUrl("/api/snapshot/speak"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            text: cleaned,
            language: targetLanguage,
          }),
          signal: controller.signal,
        });

        if (!response.ok) {
          const errBody = (await response.json().catch(() => null)) as {
            error?: string;
          } | null;
          throw new Error(
            errBody?.error ||
              `Gemini TTS request failed for ${langMeta.englishName} (HTTP ${response.status})`
          );
        }

        const data = (await response.json()) as SnapshotSpeakResponse;
        if (controller.signal.aborted) {
          return;
        }
        const binaryString = atob(data.audioBase64);
        const bytes = new Uint8Array(binaryString.length);
        for (let i = 0; i < binaryString.length; i++) {
          bytes[i] = binaryString.charCodeAt(i);
        }

        const blob = new Blob([bytes], { type: data.mimeType });
        const objectUrl = URL.createObjectURL(blob);
        audioObjectUrlRef.current = objectUrl;

        const audio = new Audio(objectUrl);
        audio.playbackRate = settings.speechRate;
        audioElementRef.current = audio;

        audio.onended = () => {
          setIsSpeaking(false);
          if (audioObjectUrlRef.current === objectUrl) {
            URL.revokeObjectURL(objectUrl);
            audioObjectUrlRef.current = null;
          }
          audioElementRef.current = null;
        };

        audio.onerror = () => {
          setIsSpeaking(false);
          setSpeechError(
            `Unable to play synthesized ${langMeta.englishName} audio.`
          );
        };

        setIsSynthesizingSpeech(false);
        setIsSpeaking(true);
        await audio.play();
      } catch (err) {
        setIsSynthesizingSpeech(false);
        setIsSpeaking(false);
        if (controller.signal.aborted && !timedOut) {
          return;
        }
        const message = timedOut
          ? `Speech synthesis timed out for ${langMeta.englishName}.`
          : err instanceof Error
          ? err.message
          : `Failed to synthesize ${langMeta.englishName} speech.`;
        setSpeechError(
          `Spoken audio failed for ${langMeta.englishName} (${langMeta.nativeName}): ${message}. The written response remains displayed below.`
        );
      } finally {
        window.clearTimeout(timer);
        if (ttsAbortRef.current === controller) {
          ttsAbortRef.current = null;
        }
      }
    },
    [settings.speechRate]
  );

  const speakText = useCallback(
    async (text: string, language?: AuraLanguage) => {
      const cleaned = text.trim();
      if (!cleaned) {
        return;
      }

      const targetLanguage = language ?? settings.language;
      const langMeta = AURA_LANGUAGES[targetLanguage];

      stopSpeaking();
      setSpeechError(null);
      setSpeechNotice(null);

      if (settings.speechEngine === "gemini") {
        await speakWithGeminiTts(cleaned, targetLanguage);
        return;
      }

      if (typeof window === "undefined" || !("speechSynthesis" in window)) {
        if (backendHealth?.geminiConfigured) {
          setSpeechNotice(
            `Browser speech is unsupported here; falling back to Gemini Neural TTS for ${langMeta.englishName}.`
          );
          await speakWithGeminiTts(cleaned, targetLanguage);
        } else {
          setSpeechError(
            `Browser text-to-speech is unsupported and Gemini Neural TTS is not configured for ${langMeta.englishName}.`
          );
        }
        return;
      }

      const voices = window.speechSynthesis.getVoices();
      const matchedVoice = findMatchingBrowserVoice(voices, targetLanguage);

      if (!matchedVoice) {
        if (backendHealth?.geminiConfigured) {
          setSpeechNotice(
            `No local browser voice is installed for ${langMeta.englishName} (${langMeta.nativeName}). Speaking via Gemini Neural TTS fallback instead.`
          );
          await speakWithGeminiTts(cleaned, targetLanguage);
        } else {
          setSpeechError(
            `No local browser voice is installed for ${langMeta.englishName} (${langMeta.nativeName}), and Gemini Neural TTS is unavailable. AURA will not speak ${langMeta.englishName} text with a mismatched voice.`
          );
        }
        return;
      }

      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(cleaned);
      utterance.voice = matchedVoice;
      utterance.lang = matchedVoice.lang;
      utterance.rate = settings.speechRate;
      utterance.onstart = () => setIsSpeaking(true);
      utterance.onend = () => setIsSpeaking(false);
      utterance.onerror = (event) => {
        setIsSpeaking(false);
        if (event.error !== "interrupted" && event.error !== "canceled") {
          setSpeechError(
            `Browser speech error for ${langMeta.englishName}: ${event.error}`
          );
        }
      };

      setIsSpeaking(true);
      window.speechSynthesis.speak(utterance);
    },
    [
      backendHealth?.geminiConfigured,
      settings.language,
      settings.speechEngine,
      settings.speechRate,
      speakWithGeminiTts,
      stopSpeaking,
    ]
  );

  const updateSettings = useCallback((patch: Partial<AccessibilitySettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
  }, []);

  const addTurn = useCallback(
    (turn: Omit<ConversationTurn, "id" | "timestamp">) => {
      setTurns((prev) => [
        ...prev,
        {
          ...turn,
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          timestamp: new Date().toISOString(),
        },
      ]);
    },
    []
  );

  const clearTurns = useCallback(() => {
    setTurns([]);
    announce("Conversation history cleared.");
  }, [announce]);

  const refreshBackendHealth = useCallback(async () => {
    try {
      const response = await fetch(apiUrl("/api/health"));
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const data = (await response.json()) as HealthCheckResponse;
      setBackendHealth(data);
      setBackendError(null);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Backend unreachable";
      setBackendError(message);
      setBackendHealth(null);
    }
  }, []);

  useEffect(() => {
    void refreshBackendHealth();
  }, [refreshBackendHealth]);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && (isSpeaking || isSynthesizingSpeech)) {
        stopSpeaking();
        playEarcon("stop");
        announce("Speech playback stopped.");
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [announce, isSpeaking, isSynthesizingSpeech, playEarcon, stopSpeaking]);

  useEffect(() => {
    return () => {
      stopSpeaking();
    };
  }, [stopSpeaking]);

  return (
    <AuraContext.Provider
      value={{
        activeExperience,
        setActiveExperience,
        settings,
        updateSettings,
        browserVoicesByLang,
        cameraState,
        setCameraState,
        micState,
        setMicState,
        turns,
        addTurn,
        clearTurns,
        isSpeaking,
        isSynthesizingSpeech,
        speechError,
        speechNotice,
        speakText,
        stopSpeaking,
        playEarcon,
        backendHealth,
        backendError,
        refreshBackendHealth,
        liveAnnouncement,
        announce,
      }}
    >
      {children}
    </AuraContext.Provider>
  );
}

export function useAura() {
  const ctx = useContext(AuraContext);
  if (!ctx) {
    throw new Error("useAura must be used inside AuraProvider.");
  }
  return ctx;
}
