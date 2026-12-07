import { Eye, Languages, Radio } from "lucide-react";
import { useCallback, useRef } from "react";
import { AURA_LANGUAGES, type AuraLanguage } from "@shared/types";
import { AccessibilityPanel } from "./components/AccessibilityPanel";
import { ConversationHistory } from "./components/ConversationHistory";
import { HardwareStatusBar } from "./components/HardwareStatusBar";
import { LiveCompanion } from "./components/LiveCompanion";
import { VisionWorkspace } from "./components/VisionWorkspace";
import { AuraProvider, useAura } from "./context/AuraContext";
import "./App.css";

function AuraShell() {
  const {
    activeExperience,
    setActiveExperience,
    settings,
    updateSettings,
    backendHealth,
    backendError,
    refreshBackendHealth,
    liveAnnouncement,
    announce,
  } = useAura();

  const stopCameraRef = useRef<() => void>(() => {});
  const registerStopCamera = useCallback((fn: () => void) => {
    stopCameraRef.current = fn;
  }, []);

  const endLiveSessionRef = useRef<() => Promise<void>>(async () => {});
  const registerEndLiveSession = useCallback((fn: () => Promise<void>) => {
    endLiveSessionRef.current = fn;
  }, []);

  const shellClasses = [
    "aura-shell",
    settings.highContrast ? "theme-high-contrast" : "theme-slate",
    settings.largeControls ? "controls-large" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={shellClasses}>
      <a className="skip-link" href="#main-content">
        Skip to main content
      </a>

      {/* Global polite announcement region for assistive technologies */}
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {liveAnnouncement}
      </div>

      <header className="aura-header">
        <div className="brand-row">
          <div>
            <h1>AURA</h1>
            <p className="aura-subtitle">
              Artificial Understanding &amp; Real-world Assistance
            </p>
          </div>

          <div className="header-right-controls">
            <div className="quick-lang-picker">
              <label htmlFor="header-language-select" className="sr-only">
                Select AURA Language
              </label>
              <Languages size={18} aria-hidden="true" />
              <select
                id="header-language-select"
                aria-label="AURA Response and Speech Language"
                value={settings.language}
                onChange={(e) => {
                  const language = e.target.value as AuraLanguage;
                  const meta = AURA_LANGUAGES[language];
                  updateSettings({ language });
                  announce(
                    `Language switched to ${meta.englishName} (${meta.nativeName}).`
                  );
                }}
              >
                <option value="en">English</option>
                <option value="hi">हिन्दी (Hindi)</option>
                <option value="bn">বাংলা (Bengali)</option>
              </select>
            </div>

            <div className="server-badge" aria-live="polite">
              {backendHealth ? (
                <span className="badge-ok">
                  Server Connected • {backendHealth.visionModel}
                </span>
              ) : backendError ? (
                <button
                  type="button"
                  className="btn btn-small btn-danger-outline"
                  onClick={() => void refreshBackendHealth()}
                >
                  Backend Disconnected (Retry)
                </button>
              ) : (
                <span className="badge-checking">Connecting to server...</span>
              )}
            </div>
          </div>
        </div>

        <nav aria-label="AURA Experiences" className="experience-tabs">
          <button
            type="button"
            className={`tab-btn ${
              activeExperience === "snapshot" ? "tab-active" : ""
            }`}
            aria-current={activeExperience === "snapshot" ? "page" : undefined}
            onClick={() => {
              void endLiveSessionRef.current();
              setActiveExperience("snapshot");
            }}
          >
            <Eye size={18} aria-hidden="true" />
            AURA Vision (Snapshot)
          </button>

          <button
            type="button"
            className={`tab-btn ${
              activeExperience === "live" ? "tab-active" : ""
            }`}
            aria-current={activeExperience === "live" ? "page" : undefined}
            onClick={() => {
              stopCameraRef.current();
              setActiveExperience("live");
            }}
          >
            <Radio size={18} aria-hidden="true" />
            AURA Live Companion
          </button>
        </nav>
      </header>

      <main id="main-content" className="aura-main" tabIndex={-1}>
        <HardwareStatusBar onStopCamera={() => stopCameraRef.current()} />
        <AccessibilityPanel />

        {activeExperience === "snapshot" ? (
          <VisionWorkspace registerStopCamera={registerStopCamera} />
        ) : (
          <LiveCompanion
            registerEndSession={registerEndLiveSession}
            registerStopCamera={registerStopCamera}
          />
        )}

        <ConversationHistory />
      </main>

      <footer className="aura-footer">
        <p>
          AURA — Snapshot Mode &amp; Live Companion • Language:{" "}
          <strong>{AURA_LANGUAGES[settings.language].nativeName}</strong> •
          Press <kbd>Esc</kbd> to stop speech or interrupt AURA.
        </p>
      </footer>
    </div>
  );
}

export function App() {
  return (
    <AuraProvider>
      <AuraShell />
    </AuraProvider>
  );
}

export default App;
