import type { Locale } from "../types";
import { reliabilityCopy } from "./reliabilityCopy";
import "./reliability.css";

export interface LoopBreakerBarProps {
  locale: Locale;
  event?: Record<string, unknown> | null;
  onDismiss?: () => void;
}

export function LoopBreakerBar({ locale, event, onDismiss }: LoopBreakerBarProps) {
  if (!event || typeof event !== "object") return null;

  const copy = reliabilityCopy(locale);
  const kind = typeof event.kind === "string" ? event.kind : "";
  const toolName = typeof event.toolName === "string" && event.toolName ? event.toolName : "tool";
  const count = typeof event.count === "number" && Number.isFinite(event.count) ? event.count : 3;

  const detail = kind === "identical-failure"
    ? copy.identicalFailure(toolName, count)
    : kind === "ping-pong-cycle"
      ? copy.pingPong(toolName, count)
      : kind === "consecutive-errors"
        ? copy.consecutiveErrors(count)
        : copy.fallbackSummary;

  const handleEscalate = () => {
    window.dispatchEvent(new CustomEvent("beichen:wave4-command", { detail: { action: "local-radar" } }));
    onDismiss?.();
  };

  return (
    <div className="wb-loop-breaker-bar" role="status" aria-live="polite">
      <span className="wb-loop-breaker-dot" aria-hidden="true" />
      <div className="wb-loop-breaker-body">
        <span className="wb-loop-breaker-title">{copy.title}</span>
        <span className="wb-loop-breaker-detail">{detail}</span>
      </div>
      <div className="wb-loop-breaker-actions">
        <button type="button" className="wb-btn wb-btn-primary" onClick={handleEscalate}>
          {copy.escalateAction}
        </button>
        {onDismiss ? (
          <button type="button" className="wb-btn" onClick={onDismiss}>
            {copy.dismiss}
          </button>
        ) : null}
      </div>
    </div>
  );
}

export default LoopBreakerBar;
