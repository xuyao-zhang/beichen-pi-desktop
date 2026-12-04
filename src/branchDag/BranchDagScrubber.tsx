import type { Locale } from "../types";

export interface BranchDagScrubberProps {
  open: boolean;
  locale: Locale;
  onClose: () => void;
  onSwitched?: () => void;
}

/** Phase 4.0 stub (owned exclusively by w4-dag-arena). */
export function BranchDagScrubber(_props: BranchDagScrubberProps) {
  return null;
}

export default BranchDagScrubber;
