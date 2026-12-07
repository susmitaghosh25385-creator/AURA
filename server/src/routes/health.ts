import { Router } from "express";
import type { HealthCheckResponse } from "../../../shared/types.js";
import { env } from "../config/env.js";
import { isGeminiConfigured } from "../services/gemini.js";

export const healthRouter = Router();

healthRouter.get("/", (_req, res) => {
  const payload: HealthCheckResponse = {
    status: "ok",
    service: "aura-server",
    activeStage: "stage-3-live-mvp",
    supportedExperiences: ["snapshot", "live"],
    supportedLanguages: ["en", "hi", "bn"],
    visionModel: env.visionModel,
    ttsModel: env.ttsModel,
    liveModel: env.liveModel,
    geminiConfigured: isGeminiConfigured(),
    liveAuthMethod: "ephemeral-token",
    timestamp: new Date().toISOString(),
  };

  res.json(payload);
});
