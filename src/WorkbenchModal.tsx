import { useId, useLayoutEffect, useRef, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { holdDialogFocus, trapTabKey } from "./dialogFocus";

/**
 * Shared modal card for the legacy app dialogs (sign-in prompts, extension
 * requests, the security notice): a labelled role="dialog" with aria-modal,
 * focus moved in on open and returned on close, Tab kept inside, and Escape
 * mapped to the dialog's own cancel action when it has one.
 */
export function ModalCard({ icon, title, className, onEscape, onSubmit, describedBy, backdropClassName, children }: {
  icon: ReactNode;
  title: ReactNode;
  className: string;
  /** Escape runs this (usually Cancel). Without it Escape does nothing: the dialog needs an explicit choice. */
  onEscape?: () => void;
  /** Renders the card as a form. */
  onSubmit?: (event: FormEvent<HTMLFormElement>) => void;
  describedBy?: string;
  backdropClassName?: string;
  children: ReactNode;
}) {
  const card = useRef<HTMLDivElement & HTMLFormElement>(null);
  const titleId = useId();
  useLayoutEffect(() => holdDialogFocus(card.current), []);
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      event.stopPropagation();
      onEscape?.();
      return;
    }
    trapTabKey(event, card.current);
  };
  const props = {
    ref: card, className: `modal-card ${className}`, role: "dialog", "aria-modal": true, "aria-labelledby": titleId,
    "aria-describedby": describedBy, tabIndex: -1, onKeyDown,
  } as const;
  const content = <>
    <div className="modal-icon" aria-hidden="true">{icon}</div>
    <h3 id={titleId}>{title}</h3>
    {children}
  </>;
  return <div className={`modal-backdrop${backdropClassName ? " " + backdropClassName : ""}`}>
    {onSubmit ? <form {...props} onSubmit={onSubmit}>{content}</form> : <div {...props}>{content}</div>}
  </div>;
}
