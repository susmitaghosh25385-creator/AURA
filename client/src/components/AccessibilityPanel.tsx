import { Languages, SlidersHorizontal } from "lucide-react";
import { useState } from "react";
import {
  AURA_LANGUAGES,
  type AuraLanguage,
  type DetailVerbosity,
  type SpeechEngine,
} from "@shared/types";
import { useAura } from "../context/AuraContext";

export function AccessibilityPanel() {
  const { settings, updateSettings, browserVoicesByLang, announce } = useAura();
  const [isOpen, setIsOpen] = useState(false);

  const selectedLangMeta = AURA_LANGUAGES[settings.language];
  const localVoiceCount = browserVoicesByLang[settings.language];

  return (
    <section aria-labelledby="a11y-heading" className="aura-card">
      <div className="panel-header-row">
        <div>
          <h2 id="a11y-heading">Accessibility &amp; Speech Settings</h2>
          <p className="muted-text">
            Shared language (<strong>{selectedLangMeta.nativeName}</strong>) and
            accessibility preferences for Snapshot Mode and Live Companion Mode.
          </p>
        </div>

        <button
          type="button"
          className="btn btn-secondary"
          aria-expanded={isOpen}
          aria-controls="a11y-settings-body"
          onClick={() => setIsOpen((prev) => !prev)}
        >
          <SlidersHorizontal size={18} aria-hidden="true" />
          {isOpen ? "Hide Settings" : "Open Settings"}
        </button>
      </div>

      {isOpen && (
        <div id="a11y-settings-body" className="settings-grid">
          <div className="setting-item">
            <label htmlFor="language-select" className="setting-label">
              <Languages size={15} aria-hidden="true" /> Response &amp; Speech
              Language
            </label>
            <select
              id="language-select"
              value={settings.language}
              onChange={(e) => {
                const language = e.target.value as AuraLanguage;
                const meta = AURA_LANGUAGES[language];
                updateSettings({ language });
                announce(
                  `Language set to ${meta.englishName} (${meta.nativeName}).`
                );
              }}
            >
              <option value="en">English</option>
              <option value="hi">हिन्दी (Hindi)</option>
              <option value="bn">বাংলা (Bengali)</option>
            </select>
            <small className="muted-text">
              {localVoiceCount > 0
                ? `${localVoiceCount} local browser voice(s) detected for ${selectedLangMeta.englishName}.`
                : `No local browser voice detected for ${selectedLangMeta.englishName}; Gemini Neural TTS fallback will be used when configured.`}
            </small>
          </div>

          <div className="setting-item">
            <label htmlFor="verbosity-select" className="setting-label">
              Description Detail
            </label>
            <select
              id="verbosity-select"
              value={settings.verbosity}
              onChange={(e) => {
                const verbosity = e.target.value as DetailVerbosity;
                updateSettings({ verbosity });
                announce(`Description detail set to ${verbosity}.`);
              }}
            >
              <option value="concise">Concise (2–4 crisp sentences)</option>
              <option value="detailed">Detailed (rich spatial layout)</option>
            </select>
          </div>

          <div className="setting-item">
            <label htmlFor="speech-engine-select" className="setting-label">
              Spoken Output Voice Engine
            </label>
            <select
              id="speech-engine-select"
              value={settings.speechEngine}
              onChange={(e) => {
                const speechEngine = e.target.value as SpeechEngine;
                updateSettings({ speechEngine });
                announce(
                  `Voice engine set to ${
                    speechEngine === "gemini"
                      ? "Gemini Neural TTS"
                      : "Browser Speech"
                  }.`
                );
              }}
            >
              <option value="browser">
                Browser Speech (Auto-falls back to Gemini TTS if language voice
                missing)
              </option>
              <option value="gemini">
                Gemini Neural TTS (Recommended for Bengali &amp; Hindi)
              </option>
            </select>
          </div>

          <div className="setting-item">
            <label htmlFor="speech-rate-select" className="setting-label">
              Speech Rate ({settings.speechRate.toFixed(1)}x)
            </label>
            <select
              id="speech-rate-select"
              value={settings.speechRate}
              onChange={(e) => {
                const rate = Number(e.target.value);
                updateSettings({ speechRate: rate });
                announce(`Speech rate set to ${rate} times.`);
              }}
            >
              <option value={0.8}>0.8x (Slower)</option>
              <option value={1.0}>1.0x (Normal)</option>
              <option value={1.2}>1.2x (Faster)</option>
              <option value={1.4}>1.4x (Rapid)</option>
            </select>
          </div>

          <label className="checkbox-card">
            <input
              type="checkbox"
              checked={settings.honestyMode}
              onChange={(e) => {
                updateSettings({ honestyMode: e.target.checked });
                announce(
                  `Honesty Mode ${e.target.checked ? "enabled" : "disabled"}.`
                );
              }}
            />
            <span>
              <strong>Honesty Mode</strong>
              <small>
                Separate clearly visible observations from uncertain or unknown
                details.
              </small>
            </span>
          </label>

          <label className="checkbox-card">
            <input
              type="checkbox"
              checked={settings.autoSpeak}
              onChange={(e) => {
                updateSettings({ autoSpeak: e.target.checked });
                announce(
                  `Auto-speak responses ${
                    e.target.checked ? "enabled" : "disabled"
                  }.`
                );
              }}
            />
            <span>
              <strong>Auto-Speak Responses</strong>
              <small>
                Automatically read each new AURA answer aloud when ready.
              </small>
            </span>
          </label>

          <label className="checkbox-card">
            <input
              type="checkbox"
              checked={settings.highContrast}
              onChange={(e) => updateSettings({ highContrast: e.target.checked })}
            />
            <span>
              <strong>High-Contrast Theme</strong>
              <small>
                Maximum text contrast and vivid yellow keyboard focus rings.
              </small>
            </span>
          </label>

          <label className="checkbox-card">
            <input
              type="checkbox"
              checked={settings.largeControls}
              onChange={(e) =>
                updateSettings({ largeControls: e.target.checked })
              }
            />
            <span>
              <strong>Extra-Large Controls</strong>
              <small>Enlarged tactile buttons for easier touch targeting.</small>
            </span>
          </label>

          <label className="checkbox-card">
            <input
              type="checkbox"
              checked={settings.earcons}
              onChange={(e) => updateSettings({ earcons: e.target.checked })}
            />
            <span>
              <strong>Audio Cue Earcons</strong>
              <small>
                Short tones for photo capture, analysis completion, and stop.
              </small>
            </span>
          </label>
        </div>
      )}
    </section>
  );
}
