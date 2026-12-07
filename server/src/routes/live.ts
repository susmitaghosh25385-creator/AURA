import { Router } from "express";
import type {
  ApiErrorResponse,
  AuraLanguage,
  LiveTokenRequest,
} from "../../../shared/types.js";
import {
  GeminiServiceError,
  createLiveEphemeralToken,
  isGeminiConfigured,
} from "../services/gemini.js";

export const liveRouter = Router();

const VALID_LANGUAGES = new Set<AuraLanguage>(["en", "hi", "bn"]);

/**
 * Mints a short-lived, single-use ephemeral token for Gemini Live API.
 * Keeps GEMINI_API_KEY strictly on the backend.
 */
liveRouter.post("/token", async (req, res) => {
  if (!isGeminiConfigured()) {
    const payload: ApiErrorResponse = {
      code: "GEMINI_NOT_CONFIGURED",
      error: "GEMINI_API_KEY is not configured on the server.",
    };
    res.status(503).json(payload);
    return;
  }

  const body = (req.body as Partial<LiveTokenRequest> | undefined) ?? {};
  const language: AuraLanguage = body.language ?? "en";

  if (!VALID_LANGUAGES.has(language)) {
    const payload: ApiErrorResponse = {
      code: "UNSUPPORTED_LANGUAGE",
      error: "Supported languages are en (English), hi (Hindi), and bn (Bengali).",
    };
    res.status(400).json(payload);
    return;
  }

  try {
    const tokenPayload = await createLiveEphemeralToken(language);
    res.json(tokenPayload);
  } catch (err) {
    if (err instanceof GeminiServiceError) {
      console.error(
        `[AURA Live Token Error] (${err.statusCode} ${err.code})`,
        err.userMessage
      );
      const payload: ApiErrorResponse = {
        code: err.code,
        error: err.userMessage,
      };
      res.status(err.statusCode).json(payload);
      return;
    }

    const message =
      err instanceof Error ? err.message : "Failed to create Live session token.";
    console.error("[AURA Live Token Error]", message);
    const payload: ApiErrorResponse = {
      code: "LIVE_TOKEN_FAILED",
      error: message,
    };
    res.status(502).json(payload);
  }
});
