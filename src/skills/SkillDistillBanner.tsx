import type { Locale } from "../types";
import { getSkillDistillCopy } from "./skillDistillCopy";
import "./skillDistill.css";

export interface SkillDistillBannerProps {
  locale: Locale;
  eligible?: Record<string, unknown> | null;
  onOpenDialog?: () => void;
  onDismiss?: () => void;
}

export function SkillDistillBanner({
  locale,
  eligible,
  onOpenDialog,
  onDismiss,
}: SkillDistillBannerProps) {
  if (!eligible || eligible.eligible === false) return null;
  const copy = getSkillDistillCopy(locale);
  const suggestedTitle = typeof eligible.suggestedTitle === "string" ? eligible.suggestedTitle.trim() : "";
  const turnId = typeof eligible.turnId === "string" ? eligible.turnId : "";
  const ratio = typeof eligible.estimatedCompressionRatio === "number" && Number.isFinite(eligible.estimatedCompressionRatio)
    ? eligible.estimatedCompressionRatio
    : undefined;

  const dismiss = () => {
    if (turnId) {
      void window.beichen?.skillDistiller?.dismiss(turnId).catch(() => undefined);
    }
    onDismiss?.();
  };

  return (
    <div
      className="wb-skill-distill-banner"
      role="status"
      aria-live="polite"
      data-testid="skill-distill-banner"
    >
      <span className="wb-skill-distill-banner-glyph" aria-hidden="true">✦</span>
      <span className="wb-skill-distill-banner-text" title={suggestedTitle || copy.bannerPrefix}>
        {suggestedTitle
          ? (locale === "zh" ? `${copy.bannerPrefix}：「${suggestedTitle}」` : `${copy.bannerPrefix}: "${suggestedTitle}"`)
          : copy.bannerPrefix}
      </span>
      {ratio && ratio >= 2 ? (
        <span className="wb-skill-distill-banner-meta">{ratio.toFixed(1)}×</span>
      ) : null}
      <button
        type="button"
        className="wb-skill-distill-banner-action"
        data-testid="skill-distill-open-btn"
        onClick={() => onOpenDialog?.()}
      >
        {copy.bannerAction}
      </button>
      <button
        type="button"
        className="wb-skill-distill-banner-dismiss"
        data-testid="skill-distill-dismiss-btn"
        onClick={dismiss}
      >
        {copy.bannerDismiss}
      </button>
    </div>
  );
}

export default SkillDistillBanner;
