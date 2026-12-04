import type { Locale } from "../types";

export interface SkillDistillBannerProps {
  locale: Locale;
  eligible?: Record<string, unknown> | null;
  onOpenDialog?: () => void;
  onDismiss?: () => void;
}

/** Phase 4.0 stub (owned exclusively by w4-skills-craft). */
export function SkillDistillBanner(_props: SkillDistillBannerProps) {
  return null;
}

export default SkillDistillBanner;
