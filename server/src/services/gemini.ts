import { GoogleGenAI, Modality } from "@google/genai";
import {
  AURA_LANGUAGES,
  type AuraLanguage,
  type LiveTokenResponse,
  type SnapshotAnalyzeRequest,
  type SnapshotAnalyzeResponse,
  type SnapshotSpeakResponse,
} from "../../../shared/types.js";
import { env } from "../config/env.js";

let cachedClient: GoogleGenAI | null = null;
let cachedAlphaClient: GoogleGenAI | null = null;

/**
 * Returns whether a Gemini API key is configured on the server.
 */
export function isGeminiConfigured(): boolean {
  return Boolean(env.geminiApiKey);
}

/**
 * Returns a shared GoogleGenAI SDK instance when GEMINI_API_KEY is set.
 */
export function getGeminiClient(): GoogleGenAI | null {
  if (!env.geminiApiKey) {
    return null;
  }

  if (!cachedClient) {
    cachedClient = new GoogleGenAI({ apiKey: env.geminiApiKey });
  }

  return cachedClient;
}

/**
 * Returns a shared v1alpha GoogleGenAI SDK instance for Live ephemeral tokens.
 */
export function getGeminiAlphaClient(): GoogleGenAI | null {
  if (!env.geminiApiKey) {
    return null;
  }

  if (!cachedAlphaClient) {
    cachedAlphaClient = new GoogleGenAI({
      apiKey: env.geminiApiKey,
      httpOptions: { apiVersion: "v1alpha" },
    });
  }

  return cachedAlphaClient;
}

const VISION_RESPONSE_SCHEMA = {
  type: "object",
  properties: {
    spokenText: {
      type: "string",
      description:
        "Clear, natural, TTS-friendly answer in the requested target language summarizing the scene or explaining/translating text.",
    },
    visibleObservations: {
      type: "array",
      items: { type: "string" },
      description:
        "Specific facts clearly visible in the image frame with spatial positions, written in the requested target language.",
    },
    uncertainOrUnknown: {
      type: "array",
      items: { type: "string" },
      description:
        "Aspects that are blurry, cut off, occluded, poorly lit, or outside the camera frame, written in the requested target language.",
    },
    extractedText: {
      type: "array",
      items: { type: "string" },
      description:
        "Exact visible text, labels, signs, or numbers transcribed verbatim in their original script and language as seen in the image.",
    },
    translatedTextSummary: {
      type: "string",
      description:
        "Explanation or translation of the extracted text in the requested target language (especially when the image text is in a different language).",
    },
    potentialObstacles: {
      type: "array",
      items: { type: "string" },
      description:
        "Potential physical obstacles, steps, edges, cords, or moving hazards visible in the image, written in the requested target language.",
    },
    safetyNote: {
      type: "string",
      description:
        "Brief reminder in the requested target language of camera field-of-view limitations without ever claiming the area is safe or obstacle-free.",
    },
  },
  required: [
    "spokenText",
    "visibleObservations",
    "uncertainOrUnknown",
    "extractedText",
    "translatedTextSummary",
    "potentialObstacles",
    "safetyNote",
  ],
};

function getLanguageInstruction(language: AuraLanguage): string {
  const lang = AURA_LANGUAGES[language];
  const scriptDetails: Record<AuraLanguage, string> = {
    en: "Write in clear, natural English.",
    hi: "Write in clear, natural Hindi using Devanagari script (हिन्दी). Do not reply in English or Romanized Hinglish unless quoting a verbatim brand/proper noun.",
    bn: "Write in clear, natural Bengali using Bengali script (বাংলা). Do not reply in English or Romanized Banglish unless quoting a verbatim brand/proper noun.",
  };

  return [
    `OUTPUT LANGUAGE REQUIREMENT (${lang.englishName} / ${lang.nativeName}, code: ${lang.code}):`,
    scriptDetails[language],
    `You MUST write 'spokenText', 'visibleObservations', 'uncertainOrUnknown', 'translatedTextSummary', 'potentialObstacles', and 'safetyNote' strictly in ${lang.englishName} (${lang.nativeName}), EVEN IF the image contains text in another language or the user prompt is in another language.`,
    `PRESERVE ORIGINAL EXTRACTED TEXT: Keep 'extractedText' verbatim in the EXACT original language and script shown in the image. Use 'translatedTextSummary' and 'spokenText' to translate or explain that text in ${lang.englishName} (${lang.nativeName}).`,
  ].join(" ");
}

function buildSystemInstruction(
  request: SnapshotAnalyzeRequest,
  language: AuraLanguage
): string {
  const verbosity = request.verbosity ?? "concise";
  const honestyEnabled = request.honestyMode ?? true;

  const modeGuidance: Record<SnapshotAnalyzeRequest["taskMode"], string> = {
    explore:
      "TASK MODE: EXPLORE SURROUNDINGS. Describe the scene spatially (foreground, left/center/right or clock-face directions, background), lighting, key objects, and any visible potential obstacles first.",
    read:
      "TASK MODE: READ TEXT (OCR). Accurately transcribe all visible printed, handwritten, screen, or label text verbatim into 'extractedText' in its original language/script. Do not invent illegible characters—mark unclear parts as [unreadable]. In 'translatedTextSummary' and 'spokenText', explain and/or translate the text into the user's selected output language.",
    ask:
      "TASK MODE: FOLLOW-UP Q&A. Answer the user's specific question about this image directly and accurately in the selected output language using only what can be seen in the image and prior follow-up context.",
  };

  const verbosityGuidance =
    verbosity === "concise"
      ? "Keep spokenText crisp and easy to listen to (2 to 4 clear sentences unless reading long text)."
      : "Provide rich, structured spatial detail in spokenText while staying well-organized and easy to follow by ear.";

  const honestyGuidance = honestyEnabled
    ? "HONESTY MODE ENABLED: Strictly separate what is directly visible in 'visibleObservations' from anything ambiguous, blurry, cut off, backlit, or out-of-frame in 'uncertainOrUnknown'. Never guess hidden text, distances, or objects outside the frame."
    : "Acknowledge uncertainty whenever visual evidence is incomplete or unclear.";

  return [
    "You are AURA (Artificial Understanding & Real-world Assistance), a calm, precise AI accessibility assistant for visually impaired users.",
    getLanguageInstruction(language),
    modeGuidance[request.taskMode],
    verbosityGuidance,
    honestyGuidance,
    "CRITICAL SAFETY RULE: Never state or imply that an area, path, floor, or crossing is 'safe', 'clear', 'hazard-free', or 'obstacle-free'. Always qualify statements by what is visible in the current camera frame, and note blind spots (below frame, behind objects, moving hazards).",
    "PRIVACY RULE: Do not speculate about personal identities of bystanders.",
  ].join("\n\n");
}

function buildUserPrompt(
  request: SnapshotAnalyzeRequest,
  language: AuraLanguage
): string {
  const lang = AURA_LANGUAGES[language];
  const sections: string[] = [];

  if (request.history && request.history.length > 0) {
    const formattedHistory = request.history
      .slice(-8)
      .map((turn) => `${turn.role === "user" ? "User" : "AURA"}: ${turn.text}`)
      .join("\n");
    sections.push(`Prior conversation about this same image:\n${formattedHistory}`);
  }

  if (request.taskMode === "explore") {
    sections.push(
      request.prompt?.trim() ||
        `Describe my surroundings in this image in ${lang.englishName} (${lang.nativeName}), noting layout, key objects, and any visible potential obstacles.`
    );
  } else if (request.taskMode === "read") {
    sections.push(
      request.prompt?.trim() ||
        `Transcribe all visible text verbatim in 'extractedText', and read/explain or translate it in ${lang.englishName} (${lang.nativeName}).`
    );
  } else {
    sections.push(
      `${
        request.prompt?.trim() || "What should I know about this image?"
      }\n\n(Respond in ${lang.englishName} / ${lang.nativeName}.)`
    );
  }

  return sections.join("\n\n");
}

/**
 * Prepares the Live Companion session instruction for Gemini Live API
 * so language preferences and mid-session language switches stay consistent.
 */
export function buildLiveSessionConfigPreview(language: AuraLanguage) {
  const lang = AURA_LANGUAGES[language];
  return {
    model: env.liveModel,
    language: lang.code,
    bcp47: lang.bcp47,
    systemInstruction: [
      "You are AURA Live Companion, a calm, natural voice-first accessibility assistant for visually impaired users.",
      `Always speak and respond in ${lang.englishName} (${lang.nativeName}) unless the user explicitly asks to switch languages.`,
      "Keep spoken answers concise, clear, and conversational.",
      "When live camera frames are shared, describe only what is directly visible in the current camera view and say clearly if the view is unclear, dark, or out of frame.",
      "CRITICAL SAFETY RULE: Never claim that an area, path, or environment is safe, clear, or obstacle-free, never promise exact spatial distances, and treat AURA as an assistive companion rather than a replacement for a white cane or guide dog.",
    ].join(" "),
    speechConfig: {
      languageCode: lang.code,
      voiceName: "Kore",
    },
  };
}

/**
 * Mints a single-use, short-lived ephemeral token on the server for browser
 * WebSocket access to Gemini Live API without exposing GEMINI_API_KEY.
 */
export async function createLiveEphemeralToken(
  language: AuraLanguage = "en"
): Promise<LiveTokenResponse> {
  const alphaClient = getGeminiAlphaClient();
  if (!alphaClient) {
    throw new Error("GEMINI_API_KEY is not configured on the server.");
  }

  const preview = buildLiveSessionConfigPreview(language);
  const expireAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();
  const newSessionExpireAt = new Date(Date.now() + 2 * 60 * 1000).toISOString();

  const authToken = await withRetryAndTimeout(
    "AURA Live token provisioning",
    async (signal) =>
      alphaClient.authTokens.create({
        config: {
          uses: 1,
          expireTime: expireAt,
          newSessionExpireTime: newSessionExpireAt,
          liveConnectConstraints: {
            model: preview.model,
            config: {
              responseModalities: [Modality.AUDIO],
              speechConfig: {
                languageCode: preview.speechConfig.languageCode,
                voiceConfig: {
                  prebuiltVoiceConfig: {
                    voiceName: preview.speechConfig.voiceName,
                  },
                },
              },
              systemInstruction: preview.systemInstruction,
              inputAudioTranscription: {},
              outputAudioTranscription: {},
              contextWindowCompression: {
                slidingWindow: {},
              },
            },
          },
          abortSignal: signal,
          httpOptions: { timeout: REQUEST_TIMEOUT_MS },
        },
      })
  );

  if (!authToken.name) {
    throw new GeminiServiceError({
      statusCode: 502,
      code: "LIVE_TOKEN_EMPTY",
      userMessage: "Gemini returned an empty ephemeral auth token.",
      attempts: 1,
    });
  }

  return {
    token: authToken.name,
    model: preview.model,
    language: preview.language,
    bcp47: preview.bcp47,
    voiceName: preview.speechConfig.voiceName,
    systemInstruction: preview.systemInstruction,
    expiresAt: authToken.expireTime ?? expireAt,
  };
}

interface RawStructuredVision {
  spokenText?: unknown;
  visibleObservations?: unknown;
  uncertainOrUnknown?: unknown;
  extractedText?: unknown;
  translatedTextSummary?: unknown;
  potentialObstacles?: unknown;
  safetyNote?: unknown;
}

function toStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter(Boolean);
}

const FALLBACK_SAFETY_NOTES: Record<AuraLanguage, string> = {
  en: "This description only reflects what is visible inside the current camera frame; objects outside the view or at ground level may not be captured.",
  hi: "यह विवरण केवल वर्तमान कैमरा फ़्रेम में दिखाई देने वाली चीज़ों पर आधारित है; फ़्रेम के बाहर या ज़मीन के पास की वस्तुएँ दिखाई न दे सकती हैं।",
  bn: "এই বর্ণনাটি কেবল বর্তমান ক্যামেরা ফ্রেমে যা দেখা যাচ্ছে তার উপর ভিত্তি করে তৈরি; ফ্রেমের বাইরের বা মেঝের কাছের বস্তু দেখা নাও যেতে পারে।",
};

const MAX_RETRY_ATTEMPTS = 3;
const BASE_BACKOFF_MS = 1000;
const REQUEST_TIMEOUT_MS = 25_000;

export class GeminiServiceError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly userMessage: string;
  readonly attempts: number;

  constructor(options: {
    statusCode: number;
    code: string;
    userMessage: string;
    attempts: number;
    cause?: unknown;
  }) {
    super(options.userMessage);
    this.name = "GeminiServiceError";
    this.statusCode = options.statusCode;
    this.code = options.code;
    this.userMessage = options.userMessage;
    this.attempts = options.attempts;
    if (options.cause !== undefined) {
      this.cause = options.cause;
    }
  }
}

function isNotFoundError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return (
    message.includes("404") ||
    message.includes("NOT_FOUND") ||
    message.includes("not_found")
  );
}

export function extractRetryableStatus(err: unknown): 503 | 429 | null {
  if (err && typeof err === "object") {
    const record = err as Record<string, unknown>;
    const numericCandidates = [
      record.status,
      record.statusCode,
      record.code,
      (record.error as Record<string, unknown> | undefined)?.code,
    ];
    for (const candidate of numericCandidates) {
      if (candidate === 503 || candidate === "503") return 503;
      if (candidate === 429 || candidate === "429") return 429;
    }
  }

  const message = err instanceof Error ? err.message : String(err);
  if (
    /\b503\b/.test(message) ||
    /UNAVAILABLE/i.test(message) ||
    /high demand/i.test(message) ||
    /overloaded/i.test(message)
  ) {
    return 503;
  }

  if (
    /\b429\b/.test(message) ||
    /RESOURCE_EXHAUSTED/i.test(message) ||
    /rate limit/i.test(message) ||
    /quota/i.test(message)
  ) {
    return 429;
  }

  return null;
}

function isTimeoutError(err: unknown): boolean {
  if (err instanceof Error) {
    if (err.name === "AbortError" || err.name === "TimeoutError") {
      return true;
    }
    if (/timed out|timeout|ETIMEDOUT/i.test(err.message)) {
      return true;
    }
  }
  return false;
}

export interface RetryOptions {
  maxAttempts?: number;
  baseBackoffMs?: number;
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Executes an async Gemini operation with per-attempt timeout and exponential
 * backoff retries for temporary HTTP 503 and 429 errors (max 3 attempts).
 */
export async function withRetryAndTimeout<T>(
  operationLabel: string,
  fn: (signal: AbortSignal) => Promise<T>,
  options: RetryOptions = {}
): Promise<T> {
  const maxAttempts = options.maxAttempts ?? MAX_RETRY_ATTEMPTS;
  const baseBackoffMs = options.baseBackoffMs ?? BASE_BACKOFF_MS;
  const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
  const sleep = options.sleep ?? defaultSleep;

  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    try {
      const result = await Promise.race([
        fn(controller.signal),
        new Promise<never>((_resolve, reject) => {
          controller.signal.addEventListener(
            "abort",
            () => {
              const timeoutErr = new Error(
                `${operationLabel} timed out after ${Math.round(
                  timeoutMs / 1000
                )} seconds.`
              );
              timeoutErr.name = "TimeoutError";
              reject(timeoutErr);
            },
            { once: true }
          );
        }),
      ]);
      return result;
    } catch (err) {
      lastError = err;

      if (timedOut || isTimeoutError(err)) {
        throw new GeminiServiceError({
          statusCode: 504,
          code: "GEMINI_TIMEOUT",
          userMessage: `${operationLabel} timed out after ${Math.round(
            timeoutMs / 1000
          )} seconds. Please try again with a smaller image or check your internet connection.`,
          attempts: attempt,
          cause: err,
        });
      }

      const retryStatus = extractRetryableStatus(err);
      if (retryStatus !== null && attempt < maxAttempts) {
        const delayMs = baseBackoffMs * 2 ** (attempt - 1);
        console.warn(
          `[AURA Gemini Retry] ${operationLabel} received HTTP ${retryStatus} (attempt ${attempt}/${maxAttempts}). Retrying in ${delayMs}ms...`
        );
        await sleep(delayMs);
        continue;
      }

      if (retryStatus === 503) {
        throw new GeminiServiceError({
          statusCode: 503,
          code: "GEMINI_TEMPORARILY_UNAVAILABLE",
          userMessage: `${operationLabel} is temporarily unavailable due to high demand on Gemini (tried ${attempt} times). Please wait a few seconds and try again.`,
          attempts: attempt,
          cause: err,
        });
      }

      if (retryStatus === 429) {
        throw new GeminiServiceError({
          statusCode: 429,
          code: "GEMINI_RATE_LIMITED",
          userMessage: `${operationLabel} reached the Gemini request rate limit after ${attempt} attempts. Please wait a moment before trying again.`,
          attempts: attempt,
          cause: err,
        });
      }

      if (isNotFoundError(err)) {
        throw new GeminiServiceError({
          statusCode: 404,
          code: "GEMINI_MODEL_NOT_FOUND",
          userMessage: `${operationLabel} could not find the requested Gemini model.`,
          attempts: attempt,
          cause: err,
        });
      }

      throw new GeminiServiceError({
        statusCode: 502,
        code: "GEMINI_REQUEST_FAILED",
        userMessage:
          err instanceof Error && err.message
            ? `${operationLabel} failed: ${err.message}`
            : `${operationLabel} failed unexpectedly. Please try again.`,
        attempts: attempt,
        cause: err,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  throw lastError;
}

function parseSampleRate(mimeType: string): number {
  const match = /rate=(\d+)/i.exec(mimeType);
  if (match) {
    const rate = Number.parseInt(match[1], 10);
    if (!Number.isNaN(rate) && rate > 0) {
      return rate;
    }
  }
  return 24000;
}

function parseChannels(mimeType: string): number {
  const match = /channels=(\d+)/i.exec(mimeType);
  if (match) {
    const channels = Number.parseInt(match[1], 10);
    if (!Number.isNaN(channels) && channels > 0) {
      return channels;
    }
  }
  return 1;
}

/**
 * Ensures browser <audio> compatibility by wrapping raw L16/PCM audio in a RIFF/WAVE header.
 */
function ensurePlayableWav(
  base64Data: string,
  mimeType: string
): { audioBase64: string; mimeType: string } {
  const lower = mimeType.toLowerCase();
  if (lower.startsWith("audio/wav") || lower.startsWith("audio/x-wav")) {
    return { audioBase64: base64Data, mimeType: "audio/wav" };
  }

  if (!lower.includes("l16") && !lower.includes("pcm")) {
    return { audioBase64: base64Data, mimeType };
  }

  const pcmBuffer = Buffer.from(base64Data, "base64");
  const sampleRate = parseSampleRate(mimeType);
  const numChannels = parseChannels(mimeType);
  const bitsPerSample = 16;
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;

  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + pcmBuffer.length, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(pcmBuffer.length, 40);

  return {
    audioBase64: Buffer.concat([header, pcmBuffer]).toString("base64"),
    mimeType: "audio/wav",
  };
}

const VISION_FALLBACK_MODELS = [
  "gemini-3.6-flash",
  "gemini-3.5-flash-lite",
] as const;

export function getVisionModelChain(): string[] {
  return Array.from(new Set([env.visionModel, ...VISION_FALLBACK_MODELS]));
}

export function isFallbackEligibleError(err: unknown): boolean {
  if (err instanceof GeminiServiceError) {
    return (
      err.statusCode === 503 || err.statusCode === 429 || err.statusCode === 404
    );
  }
  return extractRetryableStatus(err) !== null || isNotFoundError(err);
}

/**
 * Executes a Vision analysis call across an ordered model fallback chain.
 * Primary model uses full retry budget; fallback models run 1 attempt each
 * to preserve retry limits, request timeouts, and free-tier quota.
 */
export async function runVisionWithModelFallback<T>(
  models: string[],
  runForModel: (model: string, maxAttempts: number) => Promise<T>
): Promise<{ result: T; model: string }> {
  let lastError: unknown;

  for (let i = 0; i < models.length; i++) {
    const model = models[i];
    const maxAttempts = i === 0 ? MAX_RETRY_ATTEMPTS : 1;

    try {
      const result = await runForModel(model, maxAttempts);
      return { result, model };
    } catch (err) {
      lastError = err;
      const hasNext = i < models.length - 1;
      if (!hasNext || !isFallbackEligibleError(err)) {
        throw err;
      }

      const reason =
        err instanceof GeminiServiceError
          ? `${err.statusCode} ${err.code}`
          : "temporary error";
      console.warn(
        `[AURA Vision Fallback] ${model} unavailable (${reason}). Falling back to ${models[i + 1]}...`
      );
    }
  }

  throw lastError;
}

/**
 * Runs stateless (store: false) multimodal analysis on a single image snapshot.
 */
export async function analyzeVisionSnapshot(
  request: SnapshotAnalyzeRequest
): Promise<SnapshotAnalyzeResponse> {
  const client = getGeminiClient();
  if (!client) {
    throw new Error("GEMINI_API_KEY is not configured on the server.");
  }

  const language: AuraLanguage = request.language ?? "en";
  const systemInstruction = buildSystemInstruction(request, language);
  const userPrompt = buildUserPrompt(request, language);
  const modelChain = getVisionModelChain();

  const { result: rawText, model: usedModel } =
    await runVisionWithModelFallback(modelChain, (model, maxAttempts) =>
      withRetryAndTimeout(
        `AURA Vision analysis (${model})`,
        async (signal) => {
          try {
            const interaction = await client.interactions.create(
              {
                model,
                store: false,
                system_instruction: systemInstruction,
                input: [
                  {
                    type: "text",
                    text: userPrompt,
                  },
                  {
                    type: "image",
                    data: request.imageBase64,
                    mime_type: request.mimeType,
                    resolution: request.taskMode === "read" ? "high" : "medium",
                  },
                ],
                response_format: {
                  type: "text",
                  mime_type: "application/json",
                  schema: VISION_RESPONSE_SCHEMA,
                },
              },
              {
                timeout_ms: REQUEST_TIMEOUT_MS,
                retries: { strategy: "none" },
                fetchOptions: { signal },
              }
            );
            return interaction.output_text?.trim();
          } catch (err) {
            if (!isNotFoundError(err)) {
              throw err;
            }

            const fallbackResponse = await client.models.generateContent({
              model,
              contents: [
                { text: userPrompt },
                {
                  inlineData: {
                    mimeType: request.mimeType,
                    data: request.imageBase64,
                  },
                },
              ],
              config: {
                systemInstruction,
                responseMimeType: "application/json",
                responseJsonSchema: VISION_RESPONSE_SCHEMA,
                abortSignal: signal,
                httpOptions: { timeout: REQUEST_TIMEOUT_MS },
              },
            });
            return fallbackResponse.text?.trim();
          }
        },
        { maxAttempts }
      )
    );

  if (!rawText) {
    throw new Error("Gemini returned an empty response.");
  }

  let parsed: RawStructuredVision;
  try {
    parsed = JSON.parse(rawText) as RawStructuredVision;
  } catch {
    throw new Error("Gemini returned non-JSON structured output.");
  }

  const spokenText =
    typeof parsed.spokenText === "string" && parsed.spokenText.trim()
      ? parsed.spokenText.trim()
      : "I examined the image, but could not produce a clear summary.";

  const translatedTextSummary =
    typeof parsed.translatedTextSummary === "string" &&
    parsed.translatedTextSummary.trim()
      ? parsed.translatedTextSummary.trim()
      : undefined;

  const safetyNote =
    typeof parsed.safetyNote === "string" && parsed.safetyNote.trim()
      ? parsed.safetyNote.trim()
      : FALLBACK_SAFETY_NOTES[language];

  return {
    taskMode: request.taskMode,
    language,
    spokenText,
    visibleObservations: toStringArray(parsed.visibleObservations),
    uncertainOrUnknown: toStringArray(parsed.uncertainOrUnknown),
    extractedText: toStringArray(parsed.extractedText),
    translatedTextSummary,
    potentialObstacles: toStringArray(parsed.potentialObstacles),
    safetyNote,
    model: usedModel,
    timestamp: new Date().toISOString(),
  };
}

/**
 * Generates spoken audio via Gemini TTS for a given response string and language.
 */
export async function synthesizeSpeech(
  text: string,
  language: AuraLanguage = "en",
  voiceName = "Kore"
): Promise<SnapshotSpeakResponse> {
  const client = getGeminiClient();
  if (!client) {
    throw new Error("GEMINI_API_KEY is not configured on the server.");
  }

  const lang = AURA_LANGUAGES[language];
  const candidateModels = Array.from(
    new Set([
      env.ttsModel,
      "gemini-3.1-flash-tts-preview",
      "gemini-2.5-flash-preview-tts",
    ])
  );

  return withRetryAndTimeout(
    `AURA speech synthesis (${lang.englishName})`,
    async (signal) => {
      let lastError: unknown;

      for (const model of candidateModels) {
        try {
          const response = await client.models.generateContent({
            model,
            contents: text,
            config: {
              responseModalities: [Modality.AUDIO],
              speechConfig: {
                languageCode: lang.code,
                voiceConfig: {
                  prebuiltVoiceConfig: {
                    voiceName,
                  },
                },
              },
              abortSignal: signal,
              httpOptions: { timeout: REQUEST_TIMEOUT_MS },
            },
          });

          const parts = response.candidates?.[0]?.content?.parts ?? [];
          const audioPart = parts.find(
            (part) =>
              part.inlineData?.data &&
              part.inlineData.mimeType?.startsWith("audio/")
          );

          if (!audioPart?.inlineData?.data || !audioPart.inlineData.mimeType) {
            throw new Error(
              `Gemini TTS (${model}) did not return audio for ${lang.englishName}.`
            );
          }

          const playable = ensurePlayableWav(
            audioPart.inlineData.data,
            audioPart.inlineData.mimeType
          );

          return {
            audioBase64: playable.audioBase64,
            mimeType: playable.mimeType,
            model,
            language,
          };
        } catch (err) {
          lastError = err;
          if (!isNotFoundError(err)) {
            throw err;
          }
        }
      }

      throw lastError instanceof Error
        ? lastError
        : new Error(`Gemini TTS failed for ${lang.englishName}.`);
    }
  );
}
