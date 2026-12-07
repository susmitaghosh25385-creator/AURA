/**
 * Shared TypeScript interfaces between AURA client and server.
 * Preserves unified contracts for Snapshot Mode (Stage 1) and Live Companion Mode (Stage 3+).
 */

export type AssistanceMode = "snapshot" | "live";

export type VisionTaskMode = "explore" | "read" | "ask";

export type DetailVerbosity = "concise" | "detailed";

export type SpeechEngine = "browser" | "gemini";

export type AuraLanguage = "en" | "hi" | "bn";

export interface AuraLanguageOption {
  code: AuraLanguage;
  bcp47: string;
  englishName: string;
  nativeName: string;
}

export const AURA_LANGUAGES: Record<AuraLanguage, AuraLanguageOption> = {
  en: {
    code: "en",
    bcp47: "en-US",
    englishName: "English",
    nativeName: "English",
  },
  hi: {
    code: "hi",
    bcp47: "hi-IN",
    englishName: "Hindi",
    nativeName: "हिन्दी",
  },
  bn: {
    code: "bn",
    bcp47: "bn-IN",
    englishName: "Bengali",
    nativeName: "বাংলা",
  },
};

export type HardwarePermissionState =
  | "off"
  | "requesting"
  | "active"
  | "paused"
  | "denied"
  | "unavailable";

export type LiveCameraSharingMode = "off" | "on-demand" | "continuous";

export interface AccessibilitySettings {
  language: AuraLanguage;
  verbosity: DetailVerbosity;
  honestyMode: boolean;
  autoSpeak: boolean;
  speechRate: number;
  speechEngine: SpeechEngine;
  highContrast: boolean;
  largeControls: boolean;
  earcons: boolean;
  announceResponses: boolean;
}

export interface HealthCheckResponse {
  status: "ok";
  service: "aura-server";
  activeStage: "stage-3-live-mvp";
  supportedExperiences: AssistanceMode[];
  supportedLanguages: AuraLanguage[];
  visionModel: string;
  ttsModel: string;
  liveModel: string;
  geminiConfigured: boolean;
  liveAuthMethod: "ephemeral-token";
  timestamp: string;
}

export interface VisionAskHistoryTurn {
  role: "user" | "assistant";
  text: string;
}

export interface SnapshotAnalyzeRequest {
  /** Base64-encoded image payload (without data URL prefix). */
  imageBase64: string;
  /** Image MIME type. */
  mimeType: "image/jpeg" | "image/png" | "image/webp";
  /** AURA Vision task mode: explore surroundings, read text, or ask follow-up questions. */
  taskMode: VisionTaskMode;
  /** Target output language for AURA's response and explanation. Defaults to "en". */
  language?: AuraLanguage;
  /** Optional question (required when taskMode is "ask"). */
  prompt?: string;
  /** Desired level of descriptive detail. */
  verbosity?: DetailVerbosity;
  /** Distinguish directly observed details from uncertain or unknown information. */
  honestyMode?: boolean;
  /** In-memory follow-up turns for Ask Mode on the current image. */
  history?: VisionAskHistoryTurn[];
}

export interface SnapshotAnalyzeResponse {
  taskMode: VisionTaskMode;
  language: AuraLanguage;
  /** Natural spoken response formatted in the selected language for TTS playback. */
  spokenText: string;
  /** Observations clearly visible inside the current frame (in the selected language). */
  visibleObservations: string[];
  /** Details that are blurry, occluded, poorly lit, or outside the camera frame (in the selected language). */
  uncertainOrUnknown: string[];
  /** Original text transcribed verbatim in its source language/script from the image. */
  extractedText: string[];
  /** Translation or explanation of extracted text in the selected language when source text differs. */
  translatedTextSummary?: string;
  /** Potential obstacles or hazards noticed (never certifies an area as safe/clear). */
  potentialObstacles: string[];
  /** Explicit limitation reminder about camera view and physical verification. */
  safetyNote: string;
  model: string;
  timestamp: string;
}

export interface SnapshotSpeakRequest {
  text: string;
  language?: AuraLanguage;
  voiceName?: string;
}

export interface SnapshotSpeakResponse {
  audioBase64: string;
  mimeType: string;
  model: string;
  language: AuraLanguage;
}

export interface ConversationTurn {
  id: string;
  mode: AssistanceMode;
  taskMode?: VisionTaskMode;
  language: AuraLanguage;
  role: "user" | "aura";
  text: string;
  analysis?: SnapshotAnalyzeResponse;
  timestamp: string;
}

export interface LiveTokenRequest {
  language?: AuraLanguage;
}

export interface LiveTokenResponse {
  token: string;
  model: string;
  language: AuraLanguage;
  bcp47: string;
  voiceName: string;
  systemInstruction: string;
  expiresAt: string;
}

export interface ApiErrorResponse {
  error: string;
  code: string;
}
