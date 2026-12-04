import { useEffect, useState } from "react";
import type { Locale } from "../types";
import "../welcome/surfaceCraft.css";

export interface PrefillHairlineProps {
  active: boolean;
  locale: Locale;
}

const PREFILL_DELAY_MS = 350;

/**
 * Phase 1 streaming presence: appears smoothly ONLY after waiting > 350ms for the first token,
 * eliminating local-LLM prefill freeze anxiety while staying 100% invisible on fast responses.
 */
export function PrefillHairline({ active, locale }: PrefillHairlineProps) {
  const [visible, setVisible] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);

  useEffect(() => {
    if (!active) {
      setVisible(false);
      setElapsedMs(0);
      return;
    }
    const startedAt = performance.now();
    const showTimer = window.setTimeout(() => {
      setVisible(true);
      setElapsedMs(Math.round(performance.now() - startedAt));
    }, PREFILL_DELAY_MS);

    const tickTimer = window.setInterval(() => {
      setElapsedMs(Math.round(performance.now() - startedAt));
    }, 500);

    return () => {
      window.clearTimeout(showTimer);
      window.clearInterval(tickTimer);
    };
  }, [active]);

  if (!active || !visible) return null;

  const seconds = (elapsedMs / 1000).toFixed(1);
  const label = locale === "zh"
    ? `正在读取上下文并准备回复… ${seconds}s`
    : `Processing context… ${seconds}s`;

  return (
    <div
      className="wb-prefill-hairline-host"
      role="status"
      aria-live="polite"
      aria-label={label}
      data-testid="prefill-hairline"
    >
      <div className="wb-prefill-hairline-track" aria-hidden="true">
        <div className="wb-prefill-hairline-bar" />
      </div>
      <div className="wb-prefill-status-line">{label}</div>
    </div>
  );
}

export default PrefillHairline;
