import cors from "cors";
import express from "express";
import { env } from "./config/env.js";
import { healthRouter } from "./routes/health.js";
import { liveRouter } from "./routes/live.js";
import { snapshotRouter } from "./routes/snapshot.js";
import { isGeminiConfigured } from "./services/gemini.js";

const app = express();

app.use(
  cors({
    origin: env.clientOrigin,
  })
);
app.use(express.json({ limit: "15mb" }));

app.use("/api/health", healthRouter);
app.use("/api/snapshot", snapshotRouter);
app.use("/api/live", liveRouter);

app.listen(env.port, () => {
  console.log(`[AURA Server] Listening on http://localhost:${env.port}`);
  if (!isGeminiConfigured()) {
    console.warn(
      "[AURA Server] Warning: GEMINI_API_KEY is not set. Add it to server/.env to enable AURA Vision and TTS."
    );
  }
});
