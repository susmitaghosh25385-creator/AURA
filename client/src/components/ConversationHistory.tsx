import { Trash2, Volume2 } from "lucide-react";
import { AURA_LANGUAGES } from "@shared/types";
import { useAura } from "../context/AuraContext";

export function ConversationHistory() {
  const { turns, clearTurns, speakText } = useAura();

  return (
    <section aria-labelledby="history-heading" className="aura-card">
      <div className="panel-header-row">
        <div>
          <h2 id="history-heading">Session Conversation Log</h2>
          <p className="muted-text">
            Kept in memory for this session only. Private images and audio are
            not stored.
          </p>
        </div>

        {turns.length > 0 && (
          <button
            type="button"
            className="btn btn-secondary"
            onClick={clearTurns}
          >
            <Trash2 size={16} aria-hidden="true" />
            Clear Log
          </button>
        )}
      </div>

      {turns.length === 0 ? (
        <p className="muted-text">
          No interactions yet. Capture or upload an image in AURA Vision to
          begin.
        </p>
      ) : (
        <ol className="history-list">
          {turns.map((turn) => (
            <li
              key={turn.id}
              className={`history-item history-${turn.role}`}
            >
              <div className="history-meta">
                <span className="role-badge">
                  {turn.role === "aura" ? "AURA" : "You"}
                  {turn.mode === "live" ? " • LIVE" : ""}
                  {turn.taskMode ? ` • ${turn.taskMode.toUpperCase()}` : ""}
                  {` • ${AURA_LANGUAGES[turn.language].nativeName}`}
                  {turn.analysis?.model ? ` • ${turn.analysis.model}` : ""}
                </span>
                <time dateTime={turn.timestamp}>
                  {new Date(turn.timestamp).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </time>
              </div>
              <p className="history-text">{turn.text}</p>
              {turn.role === "aura" && (
                <button
                  type="button"
                  className="btn btn-small btn-secondary"
                  onClick={() => void speakText(turn.text, turn.language)}
                >
                  <Volume2 size={15} aria-hidden="true" />
                  Read Aloud
                </button>
              )}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
