import { Camera, Mic, Square, VolumeX } from "lucide-react";
import type { HardwarePermissionState } from "@shared/types";
import { useAura } from "../context/AuraContext";

const CAMERA_STATE_LABELS: Record<HardwarePermissionState, string> = {
  off: "Off",
  requesting: "Requesting Permission",
  active: "Active",
  paused: "Paused",
  denied: "Permission Denied",
  unavailable: "Unavailable",
};

const MIC_STATE_LABELS: Record<HardwarePermissionState, string> = {
  off: "Inactive",
  requesting: "Requesting Permission",
  active: "Active",
  paused: "Muted",
  denied: "Permission Denied",
  unavailable: "Unavailable",
};

export function HardwareStatusBar({
  onStopCamera,
}: {
  onStopCamera?: () => void;
}) {
  const {
    cameraState,
    micState,
    isSpeaking,
    isSynthesizingSpeech,
    stopSpeaking,
    playEarcon,
    announce,
  } = useAura();

  return (
    <section
      aria-label="Hardware and Speech Status"
      className="hardware-bar"
    >
      <div className="hardware-indicators">
        <div
          className={`status-pill status-${cameraState}`}
          aria-live="polite"
        >
          <Camera size={18} aria-hidden="true" />
          <span>
            Camera: <strong>{CAMERA_STATE_LABELS[cameraState]}</strong>
          </span>
        </div>

        <div className={`status-pill status-${micState}`} aria-live="polite">
          <Mic size={18} aria-hidden="true" />
          <span>
            Microphone: <strong>{MIC_STATE_LABELS[micState]}</strong>
          </span>
        </div>
      </div>

      <div className="hardware-actions">
        {(cameraState === "active" || cameraState === "paused") &&
          onStopCamera && (
            <button
              type="button"
              className="btn btn-danger-outline"
              onClick={onStopCamera}
            >
              <Square size={16} aria-hidden="true" />
              Stop Camera
            </button>
          )}

        {(isSpeaking || isSynthesizingSpeech) && (
          <button
            type="button"
            className="btn btn-warning"
            onClick={() => {
              stopSpeaking();
              playEarcon("stop");
              announce("Speech playback stopped.");
            }}
          >
            <VolumeX size={18} aria-hidden="true" />
            Stop Speaking (Esc)
          </button>
        )}
      </div>
    </section>
  );
}
