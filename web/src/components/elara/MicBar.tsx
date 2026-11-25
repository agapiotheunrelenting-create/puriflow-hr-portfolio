// While Elara listens: what she's doing ("Sending in 3…" once they pause), how loud they are, Send now and stop.
// A problem with the microphone stays here until dismissed or the microphone is pressed again.
import { MicOff, Send, X } from "lucide-react";
import type { Mic } from "./mic";

export function MicBar({ mic }: { mic: Mic }) {
  if (mic.active) {
    const words = mic.hearing ? "Got it. One moment…" : mic.left ? `Sending in ${mic.left}…` : mic.state === "starting" ? "Opening the microphone…" : "Listening…";
    return (
      <div className={`elara-micbar${mic.left ? " counting" : ""}`} role="status" aria-live="polite" data-testid="elara-listening">
        <span className="elara-micbar-dot" aria-hidden="true" />
        <div className="elara-micbar-main">
          <div className="elara-micbar-words">{words}</div>
          {mic.listening && mic.metered && (
            <div className="elara-micbar-level" aria-hidden="true">
              <span style={{ width: `${Math.round(8 + mic.level * 92)}%` }} />
            </div>
          )}
        </div>
        {mic.listening && (
          <button type="button" className="btn btn-sm btn-primary" onClick={mic.sendNow} data-testid="elara-send-now">
            <Send size={14} /> Send now
          </button>
        )}
        <button type="button" className="icon-btn" onClick={mic.cancel} aria-label="Stop listening" title="Stop listening">
          <X size={15} />
        </button>
      </div>
    );
  }
  if (!mic.error) return null;
  return (
    <div className="elara-micerr" role="alert" data-testid="elara-mic-error">
      <MicOff size={14} aria-hidden="true" />
      <span>{mic.error}</span>
      <button type="button" className="icon-btn" onClick={() => mic.setError("")} aria-label="Dismiss">
        <X size={13} />
      </button>
    </div>
  );
}
