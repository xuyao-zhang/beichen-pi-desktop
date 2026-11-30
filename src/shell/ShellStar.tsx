import { useEffect, useRef, useState } from "react";
import type { Locale } from "../types";

// The star beside the brand name (owner content): a double-click sends a meteor and shows the owner's channel promo.
// It loads as its own chunk, with its copy, so none of it counts against the entry bundle.
const COPY = {
  zh: { meteor: "北辰流星", hint: "双击或按 Enter 看流星", promo: "关注 B 站的北辰捡垃圾" },
  en: { meteor: "Meteor", hint: "Double-click or press Enter for a meteor", promo: "Follow 北辰捡垃圾 on Bilibili" },
} as const;

const FLIGHT_MS = 5200;
const CALM_MS = 3000;

function StarGlyph({ size = 12 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 12 12" aria-hidden="true" focusable="false">
    <path d="M6 0.8 7.1 4.9 11.2 6 7.1 7.1 6 11.2 4.9 7.1 0.8 6 4.9 4.9Z" fill="currentColor" />
  </svg>;
}

export default function ShellStar({ locale }: { locale: Locale }) {
  const text = COPY[locale];
  const [flying, setFlying] = useState(false);
  const [reduced, setReduced] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const fly = () => {
    // Only on a double-click or Enter, never on its own. With reduced motion the bubble still shows, without the flight.
    if (flying) return;
    const calm = document.querySelector(".app-shell")?.getAttribute("data-motion") === "reduce";
    setReduced(calm);
    setFlying(true);
    void Promise.resolve(window.beichen.markStarSeen()).catch(() => undefined);
    timer.current = window.setTimeout(() => setFlying(false), calm ? CALM_MS : FLIGHT_MS);
  };
  return <button type="button" className={`shell-star ${flying ? "flying" : ""}`} data-reduced={flying && reduced ? "true" : undefined} onDoubleClick={fly} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); fly(); } }} aria-label={text.meteor} title={text.hint}>
    <span className="star-core" aria-hidden="true"><StarGlyph /></span>
    {flying ? <span className="meteor-promo" role="status"><i /><strong>{text.promo}</strong></span> : null}
  </button>;
}
