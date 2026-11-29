import { chordKeys, type Chord } from "../keyboard/workbenchKeymap.ts";

/**
 * Keycaps: the one way a shortcut is drawn (docs/DESIGN_SYSTEM.md). Pass a stored chord, a chord string ("Ctrl+K",
 * "Ctrl K", "Esc") or an explicit list of keys. Every key is respelled the same way ("Ctrl", "Shift", "Alt", "Enter",
 * "Esc", "Tab", "↑", "↓"), and a chord is one group of `.wb-keycap` with a 4 px gap and no "+" drawn between caps.
 */
const SPELLING: Record<string, string> = {
  control: "Ctrl", option: "Alt", escape: "Esc", return: "Enter", up: "↑", down: "↓", left: "←", right: "→",
};

/** One key's caption: the shared spelling for named keys, an upper-case letter for a single character, "Tab" for "tab". */
export const keycapName = (key: string) => {
  const lower = key.toLowerCase();
  return SPELLING[lower.replace(/^arrow/, "")] ?? (key.length < 2 ? key.toUpperCase() : /^[a-z]+$/i.test(key) && (key === lower || key === key.toUpperCase()) ? key[0].toUpperCase() + lower.slice(1) : key);
};

/** The keycaps of a chord, in order: a stored chord, "Ctrl+Shift+D", "Ctrl K", or "Enter" ("Ctrl++" keeps its plus key). */
export const keycapNames = (chord: Chord | string, mac = false) =>
  (typeof chord === "string" ? chord.trim().split(/\s+|\+(?=.)/) : chordKeys(chord, mac)).map(keycapName);

export function Keycaps({ chord, keys, mac, className, hidden }: {
  /** A stored chord or a chord string. */
  chord?: Chord | string;
  /** Explicit keys, when the caller already has the list (a digit range such as "1–9" is kept as one cap). */
  keys?: readonly string[];
  mac?: boolean;
  /** Layout hook for the call site (margin, grid placement); never a style variant. */
  className?: string;
  /** Decorative hint next to a label that already carries the shortcut for assistive technology. */
  hidden?: boolean;
}) {
  const caps = keys ? keys.map((key) => (/^\d–\d$/.test(key) ? key : keycapName(key))) : keycapNames(chord ?? "", mac);
  return caps.length ? <span className={`wb-keycap-group${className ? ` ${className}` : ""}`} aria-hidden={hidden || undefined}>
    {caps.map((cap, index) => <kbd key={index} className="wb-keycap">{cap}</kbd>)}
  </span> : null;
}
