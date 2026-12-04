import type { Locale } from "../types";

export interface LoopBreakerBarProps {
  locale: Locale;
  event?: Record<string, unknown> | null;
  onDismiss?: () => void;
}

/** Phase 4.0 stub (owned exclusively by w4-reliability-shield). */
export function LoopBreakerBar(_props: LoopBreakerBarProps) {
  return null;
}

export default LoopBreakerBar;
