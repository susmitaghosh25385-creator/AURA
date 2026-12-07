import { Router } from "express";
import type {
  ApiErrorResponse,
  AuraLanguage,
  SnapshotAnalyzeRequest,
  SnapshotSpeakRequest,
  VisionTaskMode,
} from "../../../shared/types.js";
import {
  GeminiServiceError,
  analyzeVisionSnapshot,
  isGeminiConfigured,
  synthesizeSpeech,
} from "../services/gemini.js";

export const snapshotRouter = Router();

const VALID_MIME_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
]);

const VALID_TASK_MODES = new Set<VisionTaskMode>(["explore", "read", "ask"]);
const VALID_LANGUAGES = new Set<AuraLanguage>(["en", "hi", "bn"]);

function sendError(
  res: Parameters<Parameters<typeof snapshotRouter.post>[1]>[1],
  status: number,
  code: string,
  error: string
) {
  const payload: ApiErrorResponse = { code, error };
  res.status(status).json(payload);
}

snapshotRouter.post("/analyze", async (req, res) => {
  if (!isGeminiConfigured()) {
    sendError(
      res,
      503,
      "GEMINI_NOT_CONFIGURED",
      "GEMINI_API_KEY is not configured on the server. Add it to server/.env and restart the server."
    );
    return;
  }

  const body = req.body as Partial<SnapshotAnalyzeRequest> | undefined;
  if (!body || typeof body !== "object") {
    sendError(res, 400, "INVALID_REQUEST", "Request body must be JSON.");
    return;
  }

  if (
    typeof body.imageBase64 !== "string" ||
    body.imageBase64.trim().length === 0
  ) {
    sendError(
      res,
      400,
      "MISSING_IMAGE",
      "An image payload (imageBase64) is required."
    );
    return;
  }

  if (body.imageBase64.length > 14_000_000) {
    sendError(
      res,
      413,
      "IMAGE_TOO_LARGE",
      "Image exceeds the maximum supported size. Please capture or upload a smaller image."
    );
    return;
  }

  if (!body.mimeType || !VALID_MIME_TYPES.has(body.mimeType)) {
    sendError(
      res,
      400,
      "UNSUPPORTED_MIME_TYPE",
      "Supported image formats are image/jpeg, image/png, and image/webp."
    );
    return;
  }

  if (!body.taskMode || !VALID_TASK_MODES.has(body.taskMode)) {
    sendError(
      res,
      400,
      "INVALID_TASK_MODE",
      "taskMode must be one of: explore, read, or ask."
    );
    return;
  }

  const language: AuraLanguage = body.language ?? "en";
  if (!VALID_LANGUAGES.has(language)) {
    sendError(
      res,
      400,
      "UNSUPPORTED_LANGUAGE",
      "Supported languages are en (English), hi (Hindi), and bn (Bengali)."
    );
    return;
  }

  if (body.taskMode === "ask" && (!body.prompt || !body.prompt.trim())) {
    sendError(
      res,
      400,
      "MISSING_QUESTION",
      "Please enter or speak a question when using Ask Mode."
    );
    return;
  }

  const sanitizedHistory = Array.isArray(body.history)
    ? body.history.filter(
        (turn) =>
          turn &&
          (turn.role === "user" || turn.role === "assistant") &&
          typeof turn.text === "string" &&
          turn.text.trim().length > 0
      )
    : undefined;

  try {
    const result = await analyzeVisionSnapshot({
      imageBase64: body.imageBase64.trim(),
      mimeType: body.mimeType,
      taskMode: body.taskMode,
      language,
      prompt: typeof body.prompt === "string" ? body.prompt.trim() : undefined,
      verbosity: body.verbosity === "detailed" ? "detailed" : "concise",
      honestyMode: body.honestyMode ?? true,
      history: sanitizedHistory,
    });

    res.json(result);
  } catch (err) {
    if (err instanceof GeminiServiceError) {
      console.error(
        `[AURA Snapshot Analyze Error] (${err.statusCode} ${err.code}, attempts=${err.attempts})`,
        err.userMessage
      );
      sendError(res, err.statusCode, err.code, err.userMessage);
      return;
    }
    const message =
      err instanceof Error ? err.message : "Failed to analyze image.";
    console.error("[AURA Snapshot Analyze Error]", message);
    sendError(res, 502, "GEMINI_ANALYSIS_FAILED", message);
  }
});

snapshotRouter.post("/speak", async (req, res) => {
  if (!isGeminiConfigured()) {
    sendError(
      res,
      503,
      "GEMINI_NOT_CONFIGURED",
      "GEMINI_API_KEY is not configured on the server."
    );
    return;
  }

  const body = req.body as Partial<SnapshotSpeakRequest> | undefined;
  if (!body || typeof body.text !== "string" || !body.text.trim()) {
    sendError(res, 400, "MISSING_TEXT", "Non-empty text is required for TTS.");
    return;
  }

  const language: AuraLanguage = body.language ?? "en";
  if (!VALID_LANGUAGES.has(language)) {
    sendError(
      res,
      400,
      "UNSUPPORTED_LANGUAGE",
      "Supported languages are en (English), hi (Hindi), and bn (Bengali)."
    );
    return;
  }

  if (body.text.length > 4000) {
    sendError(
      res,
      400,
      "TEXT_TOO_LONG",
      "Text exceeds 4000 characters for a single speech request."
    );
    return;
  }

  try {
    const audioResult = await synthesizeSpeech(
      body.text.trim(),
      language,
      typeof body.voiceName === "string" ? body.voiceName.trim() : undefined
    );
    res.json(audioResult);
  } catch (err) {
    if (err instanceof GeminiServiceError) {
      console.error(
        `[AURA Snapshot TTS Error] (${err.statusCode} ${err.code}, attempts=${err.attempts})`,
        err.userMessage
      );
      sendError(res, err.statusCode, err.code, err.userMessage);
      return;
    }
    const message =
      err instanceof Error ? err.message : "Failed to synthesize speech.";
    console.error("[AURA Snapshot TTS Error]", message);
    sendError(res, 502, "GEMINI_TTS_FAILED", message);
  }
});
