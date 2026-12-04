import { useEffect, useState } from "react";
import type { Locale } from "../types";
import { computeHudCopy, type PrivacyMode } from "./computeHudCopy";
import "./computeHud.css";

export interface LocalStatusDotProps {
  locale: Locale;
  onOpenHud?: () => void;
}

/**
 * Serene 6px local/hybrid status dot in the Title Bar.
 * Strict progressive disclosure: renders NULL (0 resting chrome) when in pure cloud mode
 * with no local compute cliff alerts.
 */
export function LocalStatusDot({ locale, onOpenHud }: LocalStatusDotProps) {
  const [mode, setMode] = useState<PrivacyMode>("cloud");
  const [alertSeverity, setAlertSeverity] = useState<"none" | "warning" | "critical">("none");
  const api = window.beichen?.localCompute;

  useEffect(() => {
    if (!api) return;
    let active = true;
    void api.getPrivacyMode().then(
      (next) => {
        if (active && (next === "air-gapped" || next === "hybrid" || next === "cloud")) {
          setMode(next);
        }
      },
      () => undefined,
    );
    const stopPrivacy = api.onPrivacyChanged((payload) => {
      if (payload?.mode === "air-gapped" || payload?.mode === "hybrid" || payload?.mode === "cloud") {
        setMode(payload.mode);
      }
    });
    const stopCliff = api.onCliffAlert((payload) => {
      const list = Array.isArray(payload?.alerts) ? payload.alerts as Array<{ severity?: string }> : [];
      if (!list.length) {
        setAlertSeverity("none");
      } else if (list.some((item) => item?.severity === "critical")) {
        setAlertSeverity("critical");
      } else {
        setAlertSeverity("warning");
      }
    });
    return () => {
      active = false;
      stopPrivacy?.();
      stopCliff?.();
    };
  }, [api]);

  // Pure cloud profile with no alerts: 0 resting chrome.
  if (mode === "cloud" && alertSeverity === "none") return null;

  const copy = computeHudCopy(locale);
  const label = copy.dotLabel(mode, alertSeverity !== "none");
  const dotClass = alertSeverity === "critical"
    ? "chud-dot chud-dot--critical"
    : alertSeverity === "warning"
      ? "chud-dot chud-dot--warn"
      : mode === "air-gapped"
        ? "chud-dot chud-dot--airgap"
        : "chud-dot";

  return (
    <button
      type="button"
      className="chud-dot-btn"
      aria-label={label}
      title={label}
      data-compute-mode={mode}
      onClick={onOpenHud}
    >
      <span className={dotClass} aria-hidden="true" />
    </button>
  );
}

export default LocalStatusDot;
