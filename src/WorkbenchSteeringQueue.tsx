import { CornerDownLeft } from "lucide-react";
import { sessionControlsCopy } from "./sessionControlsCopy";
import { queuedCount } from "./sessionControlsState";
import type { SteeringQueue } from "./sessionControlsTypes";
import type { Locale } from "./types";
import "./sessionControls.css";

/**
 * Messages submitted while a run is active. Pi delivers steering after the
 * current assistant turn finishes its tool calls and before the next model
 * call; follow-ups wait until the run would otherwise settle.
 */
export function WorkbenchSteeringQueue({ queue, locale, busy, onEdit }: {
  queue: SteeringQueue;
  locale: Locale;
  busy: boolean;
  onEdit(): void;
}) {
  const text = sessionControlsCopy(locale);
  const count = queuedCount(queue);
  if (!count) return null;
  const items = [
    ...queue.steering.map((value) => ({ kind: text.queuedSteer, value, type: "steer" })),
    ...queue.followUp.map((value) => ({ kind: text.queuedFollowUp, value, type: "follow-up" })),
  ];
  return <section className="wb-steer-queue" aria-label={text.queuedTitle}>
    <header>
      <CornerDownLeft size={13} aria-hidden="true" />
      <strong>{text.queuedTitle}</strong>
      <span className="wb-steer-count" aria-hidden="true">{count}</span>
      <button type="button" disabled={busy} onClick={onEdit}>{text.queueEdit}</button>
    </header>
    <ol aria-live="polite">
      {items.map((item, index) => <li key={item.type + index} data-queue-kind={item.type}>
        <span className="wb-steer-kind">{item.kind}</span>
        <span className="wb-steer-text" title={item.value}>{item.value}</span>
      </li>)}
    </ol>
  </section>;
}
