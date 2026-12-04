import type { Locale } from "../types";

export interface ArenaTurnViewProps {
  open: boolean;
  locale: Locale;
  onClose: () => void;
  onWinnerPicked?: () => void;
}

/** Phase 4.0 stub (owned exclusively by w4-dag-arena). */
export function ArenaTurnView(_props: ArenaTurnViewProps) {
  return null;
}

export default ArenaTurnView;
