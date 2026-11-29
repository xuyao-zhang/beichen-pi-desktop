import type { ReactNode } from "react";
import "./emptyState.css";

/**
 * The one empty state (A-P2-12): a 16 px meta icon, a 13/600 title, an optional 12/400 one-line help and an optional action,
 * centered at about a third of the height and never wider than 320 px. Pages use this instead of a bare sentence.
 */
export function EmptyState({ icon, title, help, children, className = "" }: {
  icon?: ReactNode;
  title: string;
  help?: string;
  children?: ReactNode;
  className?: string;
}) {
  return <div className={`wb-empty-state ${className}`.trim()} role="status">
    {icon ? <span className="wb-empty-state-icon" aria-hidden="true">{icon}</span> : null}
    <strong className="wb-empty-state-title">{title}</strong>
    {help ? <span className="wb-empty-state-help">{help}</span> : null}
    {children ? <div className="wb-empty-state-actions">{children}</div> : null}
  </div>;
}
