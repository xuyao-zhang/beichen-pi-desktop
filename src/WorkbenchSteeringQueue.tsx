import { CornerDownLeft, Pencil, X } from "lucide-react";
import { sessionControlsCopy } from "./sessionControlsCopy";
import { queuedCount } from "./sessionControlsState";
import type { SteeringQueue } from "./sessionControlsTypes";
import type { Locale } from "./types";
import { composerCopy } from "./composer/composerCopy.ts";
import "./sessionControls.css";
import "./composer/composer.css";

/**
 * Messages submitted while a run is active. Pi delivers steering after the
 * current assistant turn finishes its tool calls and before the next model
 * call; follow-ups wait until the run would otherwise settle. Each message can
 * be moved back into the composer or removed before it is delivered.
 */
export function WorkbenchSteeringQueue({ queue, locale, busy, onEdit, onEditItem, onRemoveItem }: {
  queue: SteeringQueue;
  locale: Locale;
  busy: boolean;
  onEdit(): void;
  /** Moves the message at this position (as listed) into the composer; the others stay queued. */
  onEditItem?(index: number): void;
  onRemoveItem?(index: number): void;
}) {
  const text = sessionControlsCopy(locale);
  const actions = composerCopy(locale);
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
      <button className="wb-btn" type="button" disabled={busy} onClick={onEdit}>{text.queueEdit}</button>
    </header>
    <ol aria-live="polite">
      {items.map((item, index) => <li key={item.type + index} data-queue-kind={item.type} data-queue-index={index}>
        <span className="wb-steer-kind">{item.kind}</span>
        <span className="wb-steer-text" title={item.value}>{item.value}</span>
        {onEditItem || onRemoveItem ? <span className="wb-steer-item-actions">
          {onEditItem ? <button type="button" className="wb-steer-edit" disabled={busy} aria-label={`${actions.editQueued}: ${item.value.slice(0, 80)}`} title={actions.editQueued}
            onClick={() => onEditItem(index)}><Pencil size={12} aria-hidden="true" /></button> : null}
          {onRemoveItem ? <button type="button" className="wb-steer-remove" disabled={busy} aria-label={`${actions.removeQueued}: ${item.value.slice(0, 80)}`} title={actions.removeQueued}
            onClick={() => onRemoveItem(index)}><X size={13} aria-hidden="true" /></button> : null}
        </span> : null}
      </li>)}
    </ol>
  </section>;
}
