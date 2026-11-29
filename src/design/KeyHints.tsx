import { Keycaps } from "./Keycaps.tsx";

/**
 * A footer of key hints from a copy string such as "↑↓ Select · ↵ Open · Tab Scope · Esc Close": each segment is the
 * keys, then the action. The keys become keycaps (arrows split into one cap each, "↵" spelled "Enter"), the actions stay text.
 */
export function KeyHints({ text, className }: { text: string; className?: string }) {
  const segments = text.split(/\s·\s/).map((segment) => segment.trim()).filter(Boolean);
  return <span className={`wb-key-hints${className ? ` ${className}` : ""}`} aria-hidden="true">
    {segments.map((segment, index) => {
      const [keyToken, ...rest] = segment.split(/\s+/);
      const keys = /^[↑↓←→]+$/.test(keyToken) ? Array.from(keyToken) : [keyToken === "↵" ? "Enter" : keyToken];
      return <span key={index} className="wb-key-hint"><Keycaps keys={keys} />{rest.join(" ")}</span>;
    })}
  </span>;
}
