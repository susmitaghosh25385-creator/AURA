import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const envCandidates = [
  path.resolve(process.cwd(), ".env"),
  path.resolve(process.cwd(), "server/.env"),
  path.resolve(currentDir, "../../.env"),
  path.resolve(currentDir, "../../../../.env"),
];

const envPath = envCandidates.find((candidate) => fs.existsSync(candidate));
if (envPath) {
  dotenv.config({ path: envPath });
} else {
  dotenv.config();
}

export interface ServerConfig {
  port: number;
  geminiApiKey: string | undefined;
  clientOrigin: string;
  visionModel: string;
  ttsModel: string;
  liveModel: string;
}

const parsedPort = Number.parseInt(process.env.PORT ?? "3001", 10);

export const env: ServerConfig = {
  port: Number.isNaN(parsedPort) ? 3001 : parsedPort,
  geminiApiKey: process.env.GEMINI_API_KEY?.trim() || undefined,
  clientOrigin: process.env.CLIENT_ORIGIN?.trim() || "http://localhost:5173",
  visionModel: process.env.GEMINI_VISION_MODEL?.trim() || "gemini-3.8-flash",
  ttsModel: process.env.GEMINI_TTS_MODEL?.trim() || "gemini-3.8-flash-lite-tts",
  liveModel: process.env.GEMINI_LIVE_MODEL?.trim() || "gemini-3.8-live",
};
