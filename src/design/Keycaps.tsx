/**
 * Keycaps: the one way a shortcut is drawn (docs/DESIGN_SYSTEM.md). Pass a chord string ("Ctrl+K",
 * "Ctrl K", "Esc") or the list of keys the keymap gives (`chordKeys`). Every key is respelled the same way ("Ctrl", "Shift", "Alt", "Enter",
 * "Esc", "Tab"; arrows come from the keymap as "↑" and "↓"), and a chord is one group of `.wb-keycap` with a 4 px gap and no "+" drawn between caps.
 */
const SPELLING: Record<string, string> = { control: "Ctrl", option: "Alt", escape: "Esc", return: "Enter" };

/** One key's caption: the shared spelling for named keys, an upper-case letter for a single character, "Tab" for "tab" or "TAB". */
export const keycapName = (key: string) => {
  const lower = key.toLowerCase();
  return SPELLING[lower] ?? (key.length < 2 ? key.toUpperCase() : /^[a-z]+$/i.test(key) && (key === lower || key === key.toUpperCase()) ? key[0].toUpperCase() + lower.slice(1) : key);
};

/** The keycaps of a chord string, in order: "Ctrl+Shift+D", "Ctrl K" or "Enter" ("Ctrl++" keeps its plus key). */
export const keycapNames = (chord: string) => chord.trim().split(/\s+|\+(?=.)/).map(keycapName);

export function Keycaps({ chord, keys, className, hidden }: {
  /** A chord string such as "Ctrl+K". */
  chord?: string;
  /** Explicit keys, when the caller already has the list from the keymap (a digit range such as "1–9" is one cap). */
  keys?: readonly string[];
  /** Layout hook for the call site (margin, grid placement); never a style variant. */
  className?: string;
  /** Decorative hint next to a label that already carries the shortcut for assistive technology. */
  hidden?: boolean;
}) {
  const caps = keys ?? keycapNames(chord ?? "");
  return caps.length ? <span className={`wb-keycap-group${className ? ` ${className}` : ""}`} aria-hidden={hidden || undefined}>
    {caps.map((cap, index) => <kbd key={index} className="wb-keycap">{cap}</kbd>)}
  </span> : null;
}
