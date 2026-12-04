/**
 * The index in a group's full pane list for a drop at tab position `position` among the tabs on screen
 * (`visible`, which still holds the dragged tab when it moves inside its own group). Past the last tab means the end.
 */
export function dockDropSlot(panes: readonly string[], visible: readonly string[], position: number): number {
  const at = position < visible.length ? panes.indexOf(visible[position]) : panes.indexOf(visible.at(-1) ?? "") + 1;
  return at < 0 ? panes.length : at;
}
