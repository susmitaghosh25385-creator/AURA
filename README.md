# AURA — Artificial Understanding & Real-world Assistance

AURA is a Gemini-powered AI accessibility assistant designed to help visually impaired users understand their surroundings through snapshot visual analysis, multilingual speech, and real-time voice + camera interaction.

## Implemented Features

1. **AURA Snapshot Mode (`AURA Vision`)**
   - **Image Capture & Upload:** Explicit browser camera capture (`Start Camera`, `Capture Photo`, `Stop Camera`) and file upload / drag-and-drop (`JPEG`, `PNG`, `WebP`).
   - **Explore Mode:** Structured spatial layout description, lighting context, key objects, and visible potential obstacles.
   - **Read Mode:** High-resolution OCR transcribing visible printed, handwritten, screen, or label text verbatim in its original script (`extractedText`) alongside selected-language explanation/translation.
   - **Ask Mode:** Follow-up visual Q&A over the active snapshot with optional browser speech dictation.
   - **Honesty Mode:** Explicitly separates directly visible observations from blurry, occluded, poorly lit, or out-of-frame details.
   - **Vision Model Fallback Chain:** Starts with `gemini-3.8-flash` and falls back to `gemini-3.6-flash` and `gemini-3.5-flash-lite` on eligible temporary availability, rate-limit, or model-not-found errors while preserving retry limits and request timeouts.

2. **AURA Live Voice Companion**
   - **Bidirectional Gemini Live Audio:** Continuous voice conversation powered by `gemini-3.8-live` over WebSockets with `16 kHz` mono PCM AudioWorklet microphone capture and `24 kHz` mono PCM audio playback.
   - **Turn-Taking & Interruption:** Automatic server Voice Activity Detection (VAD), immediate playback queue flushing on `serverContent.interrupted`, manual `Interrupt AURA` button, and global `Escape` shortcut (active outside text inputs).
   - **Independent Microphone Controls:** Separate `Start Live Session`, `Mute / Unmute Microphone`, and `End Session` controls synchronized with the top Hardware Status Bar.
   - **Context Preservation & Long Sessions:** Live interim and finalized transcripts saved to the shared Session Conversation Log, mid-session language switching without dropping context, sliding-window context compression, and `goAway` / session resumption support.

3. **Live Camera Sharing inside Live Companion**
   - **Independent Camera Lifecycle:** `Turn Camera ON`, `Pause Camera`, `Resume Camera`, and `Turn Camera OFF` operate independently from microphone audio—voice-only conversation continues smoothly if camera is off, paused, denied, or unavailable.
   - **Controlled Frame Streaming:** Live `<video>` preview samples JPEG frames (longest side capped at `768px`, `0.72` quality, selectable `0.5 FPS`, `1 FPS` default, or `2 FPS`) with non-overlapping encoding and streams frames simultaneously alongside audio via `session.sendRealtimeInput({ video })`.
   - **Voice Control Triggers:** Spoken commands (for example `"AURA, turn on the camera"`, `"pause camera"`, `"resume camera"`, `"AURA, turn off the camera"`) trigger UI/stream actions while respecting browser camera permission rules.

4. **Multilingual & Accessibility Support**
   - **Languages:** Full support for **English (`en`)**, **हिन्दी / Hindi (`hi`)**, and **বাংলা / Bengali (`bn`)** across Snapshot Mode, Live Companion, and spoken output (Browser SpeechSynthesis with automatic fallback to Gemini Neural TTS via `gemini-3.8-flash-lite-tts`).
   - **Accessibility-First Design:** Skip-to-content link, `3px` `:focus-visible` outlines, high-contrast dark and slate themes, `44px` / `54px` (`Large Controls`) interactive targets, global `aria-live="polite"` announcements, separate Camera and Microphone status indicators, audible feedback earcons, and clear assistive safety boundaries.

5. **Backend Ephemeral Token Security**
   - `GEMINI_API_KEY` stays strictly on the backend (`server/`).
   - Browser Live sessions authenticate via `POST /api/live/token`, which mints short-lived, single-use (`uses: 1`) ephemeral tokens without ever exposing the permanent API key to the client.

## Technology Stack

- **Frontend (`client/`):** React 19, TypeScript, Vite 6, Web Audio API (`AudioWorklet`), `@google/genai` (`^3.7.0`), `lucide-react`
- **Backend (`server/`):** Node.js, Express, TypeScript, `tsx`, `@google/genai` (`^2.3.0`), `cors`, `dotenv`
- **Shared Contracts (`shared/`):** Shared TypeScript interfaces and language definitions (`shared/types.ts`)

## Folder Structure

```text
AURA/
├── client/                  # React + Vite frontend
│   ├── public/              # Static assets & AudioWorklet processor (audio-capture-worklet.js)
│   └── src/
│       ├── components/      # AccessibilityPanel, ConversationHistory, HardwareStatusBar, LiveCompanion, VisionWorkspace
│       ├── context/         # Shared AuraContext settings, TTS playback, hardware status, and session log
│       └── lib/             # liveAudio.ts, liveCamera.ts, liveSession.ts, pcmUtils.ts
├── server/                  # Express + TypeScript backend API
│   ├── .env.example         # Backend environment variable template (copy to server/.env)
│   └── src/
│       ├── config/          # Environment loading and model configuration (env.ts)
│       ├── routes/          # /api/health, /api/snapshot, /api/live
│       └── services/        # Gemini Vision, Neural TTS, and Live ephemeral token service (gemini.ts)
├── shared/                  # Shared frontend/backend TypeScript types (types.ts)
├── .gitignore
└── package.json             # Workspace dev, typecheck, and build scripts
```

## Prerequisites

- **Node.js** 20+ (tested on Node.js v24) and **npm**
- A modern Chromium browser (**Google Chrome** or **Microsoft Edge**) running on `localhost` or `HTTPS` (required for `getUserMedia` and `AudioWorklet`)
- A **Google Gemini API key**

## Local Installation

From the repository root:

```bash
npm install
npm --prefix server install
npm --prefix client install
```

*(On restricted Windows PowerShell environments, use `npm.cmd` instead of `npm` when invoking commands directly in PowerShell.)*

## Environment Variable Setup

1. Copy `server/.env.example` to `server/.env`:
   ```bash
   cp server/.env.example server/.env
   ```
   *(PowerShell: `Copy-Item server/.env.example server/.env`)*

2. Open `server/.env` and set your backend Gemini API key:
   ```env
   PORT=3001
   GEMINI_API_KEY=your_gemini_api_key_here
   CLIENT_ORIGIN=http://localhost:5173

   # Optional model overrides
   GEMINI_VISION_MODEL=gemini-3.8-flash
   GEMINI_TTS_MODEL=gemini-3.8-flash-lite-tts
   GEMINI_LIVE_MODEL=gemini-3.8-live
   ```

Do **not** place API keys in `client/`, `.env.example`, or any `VITE_*` variables.

## Development & Build Commands

Run from the repository root (`npm` on bash/CI/macOS/Linux, or `npm.cmd` in Windows PowerShell):

- **Start both backend (`http://localhost:3001`) and frontend (`http://localhost:5173`):**
  ```bash
  npm run dev
  ```
- **Run server or client individually:**
  ```bash
  npm run dev:server
  npm run dev:client
  ```
- **Run TypeScript checks (`server` and `client`):**
  ```bash
  npm run typecheck
  ```
- **Build production bundles (`server/dist/` and `client/dist/`):**
  ```bash
  npm run build
  ```

## Security & Safety Notes

- Never commit `.env`, `server/.env`, `*.local` env files, `node_modules/`, `dist/`, or `*.tsbuildinfo`.
- `GEMINI_API_KEY` must remain exclusively on the server; client Live WebSocket connections use server-issued single-use ephemeral tokens.
- Camera frames and microphone audio are processed transiently and are not written to disk or persisted across sessions.
- **Assistive Safety Boundary:** Visual descriptions depend strictly on current camera framing and lighting. AURA never guarantees that a path or environment is safe or obstacle-free and is not a replacement for a white cane, guide dog, or orientation and mobility training.
