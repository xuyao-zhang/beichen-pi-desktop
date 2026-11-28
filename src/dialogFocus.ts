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
    if (previous?.isConnected && (!current || current === document.body || node.contains(current))) previous.focus({ preventScroll: true });
  };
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
