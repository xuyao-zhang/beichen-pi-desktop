/**
 * Focus management for non-<dialog> modal layers (the settings drawer):
 * focus moves into the layer when it mounts, Tab stays inside it, and focus
 * returns to the control that opened it when it closes.
 */
const FOCUSABLE = "a[href], button:not(:disabled), input:not(:disabled):not([type=hidden]), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex='-1'])";

export function holdDialogFocus(node: HTMLElement | null) {
  if (!node) return;
  const previous = document.activeElement instanceof HTMLElement && !node.contains(document.activeElement) ? document.activeElement : null;
  if (!node.contains(document.activeElement)) node.focus({ preventScroll: true });
  return () => {
    const current = document.activeElement;
    if (previous?.isConnected && (!current || current === document.body || node.contains(current))) restoreFocusAfterCommit(previous);
  };
}

/**
 * Gives focus back to `target` once React has finished committing.
 *
 * A dialog closes in an effect cleanup, while React is committing, and React ignores DOM events
 * dispatched during a commit. Focus moved then (by `previous.focus()` or by a modal <dialog> closing,
 * which hands focus back itself) reaches the element, but not its onFocus handlers: the composer would
 * look focused while its slash and @ menus believe it is not. After the commit the element is focused
 * again (blurred first if the browser already restored it) so its handlers run; `after` runs once it
 * has focus, for example to put the caret back.
 */
export function restoreFocusAfterCommit(target: HTMLElement, after?: () => void) {
  queueMicrotask(() => {
    if (!target.isConnected) return;
    if (document.activeElement === target) target.blur();
    if (document.activeElement && document.activeElement !== document.body) return;
    target.focus({ preventScroll: true });
    if (document.activeElement === target) after?.();
  });
}

/** Keeps Tab and Shift+Tab cycling inside the container. Returns true when it moved focus. */
export function trapTabKey(event: { key: string; shiftKey: boolean; preventDefault: () => void }, container: HTMLElement | null) {
  if (event.key !== "Tab" || !container) return false;
  const items = [...container.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((item) => item.getClientRects().length && !item.closest("[hidden], [inert]"));
  if (!items.length) return false;
  const first = items[0];
  const last = items[items.length - 1];
  const active = document.activeElement;
  if (event.shiftKey && (active === first || active === container || !container.contains(active))) {
    event.preventDefault();
    last.focus();
    return true;
  }
  if (!event.shiftKey && (active === last || !container.contains(active))) {
    event.preventDefault();
    first.focus();
    return true;
  }
  return false;
}
