import type { Locale } from "../types";

export interface ReceiptBadgeProps {
  locale: Locale;
  receipt?: Record<string, unknown> | null;
}

/** Phase 4.0 stub (owned exclusively by w4-reliability-shield). */
export function ReceiptBadge(_props: ReceiptBadgeProps) {
  return null;
}

export default ReceiptBadge;
