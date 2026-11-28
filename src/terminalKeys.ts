/**
 * Where a key pressed inside the integrated terminal goes.
 *
 * - "window": workbench chords (Ctrl/Cmd+Shift+M maximize, +T reopen closed panel,
 *   +L switch view) and F6 / Shift+F6 pane cycling. xterm would otherwise turn them
 *   into shell control bytes and stop the event, so the workbench never saw them and
 *   keyboard users were trapped in the terminal.
 * - "clipboard": Ctrl/Cmd+Shift+C copies the selection, Ctrl/Cmd+Shift+V pastes.
 * - "shell": everything else is the shell's input.
 */
export type TerminalKeyRoute = "window" | "clipboard" | "shell";

export interface TerminalKey {
  type: string;
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

const WINDOW_CHORDS = new Set(["m", "t", "l"]);

export function terminalKeyRoute(event: TerminalKey): TerminalKeyRoute {
  if (event.type !== "keydown") return "shell";
  const primary = event.ctrlKey || event.metaKey;
  if (event.key === "F6" && !primary && !event.altKey) return "window";
  if (!primary || !event.shiftKey || event.altKey) return "shell";
  const key = event.key.toLowerCase();
  if (WINDOW_CHORDS.has(key)) return "window";
  if (key === "c" || key === "v") return "clipboard";
  return "shell";
}
