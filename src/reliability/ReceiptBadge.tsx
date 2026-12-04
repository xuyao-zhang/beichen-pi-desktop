import type { Locale } from "../types";
import { ExecutionReceiptStrip } from "../receipts/ExecutionReceiptStrip";

export interface ReceiptBadgeProps {
  locale: Locale;
  receipt?: Record<string, unknown> | null;
}

export function ReceiptBadge({ locale, receipt }: ReceiptBadgeProps) {
  return <ExecutionReceiptStrip locale={locale} receipt={receipt} />;
}

export default ReceiptBadge;
