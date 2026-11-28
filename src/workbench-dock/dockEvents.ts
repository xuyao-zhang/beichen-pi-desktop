/** Fired whenever dock geometry may have moved, including each frame of a pane transition. */
export const DOCK_LAYOUT_EVENT = "beichen:dock-layout";

/**
 * True while a dock drag, menu or modal dialog sits over the workbench. A native view (the Browser
 * preview) draws above the page, so it hides until the overlay is gone.
 */
export function workbenchOverlayActive(): boolean {
  return Boolean(document.querySelector("dialog[open], [data-workbench-overlay]") || document.body.dataset.dockDragging);
}
