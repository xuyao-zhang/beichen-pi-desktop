import { lazy, Suspense, useEffect, useState } from "react";
import type { Locale } from "../../types";

const DeferredComputeHudPopover = lazy(() => import("../../computeHud/ComputeHudPopover"));
const DeferredContextXRayPopover = lazy(() => import("../../contextXray/ContextXRayPopover"));
const DeferredBranchDagScrubber = lazy(() => import("../../branchDag/BranchDagScrubber"));
const DeferredArenaTurnView = lazy(() => import("../../arena/ArenaTurnView"));
const DeferredArenaComposerBar = lazy(() => import("../../arena/ArenaComposerBar"));
const DeferredLoopBreakerBar = lazy(() => import("../../reliability/LoopBreakerBar"));
const DeferredReceiptBadge = lazy(() => import("../../reliability/ReceiptBadge"));
const DeferredSkillDistillBanner = lazy(() => import("../../skills/SkillDistillBanner"));
const DeferredSkillDistillDialog = lazy(() => import("../../skills/SkillDistillDialog"));

export interface Wave4CommandDetail {
  action:
    | "compute-hud"
    | "context-xray"
    | "arena"
    | "branch-dag"
    | "skill-distill"
    | "airgap-toggle"
    | "local-radar"
    | "welcome-prompt";
  text?: string;
  open?: boolean;
}

export function DeferredWave4Overlays({
  locale,
  onPrompt,
  onRefresh,
  onOpenSettings,
}: {
  locale: Locale;
  onPrompt: (text: string) => void;
  onRefresh: () => void;
  onOpenSettings: (tab: string) => void;
}) {
  const [computeHudOpen, setComputeHudOpen] = useState(false);
  const [xrayOpen, setXrayOpen] = useState(false);
  const [branchDagOpen, setBranchDagOpen] = useState(false);
  const [arenaOpen, setArenaOpen] = useState(false);
  const [distillOpen, setDistillOpen] = useState(false);
  const [loopEvent, setLoopEvent] = useState<Record<string, unknown> | null>(null);
  const [latestReceipt, setLatestReceipt] = useState<Record<string, unknown> | null>(null);
  const [skillEligible, setSkillEligible] = useState<Record<string, unknown> | null>(null);

  useEffect(() => {
    const onCommand = (event: Event) => {
      const detail = (event as CustomEvent<Wave4CommandDetail>).detail;
      if (!detail?.action) return;
      switch (detail.action) {
        case "compute-hud":
          setComputeHudOpen((current) => (typeof detail.open === "boolean" ? detail.open : !current));
          break;
        case "context-xray":
          setXrayOpen((current) => (typeof detail.open === "boolean" ? detail.open : !current));
          break;
        case "branch-dag":
          setBranchDagOpen((current) => (typeof detail.open === "boolean" ? detail.open : !current));
          break;
        case "arena":
          setArenaOpen((current) => (typeof detail.open === "boolean" ? detail.open : !current));
          break;
        case "skill-distill":
          setDistillOpen((current) => (typeof detail.open === "boolean" ? detail.open : !current));
          break;
        case "local-radar":
          onOpenSettings("models");
          break;
        case "airgap-toggle": {
          const api = window.beichen.localCompute;
          if (!api) break;
          void api.getPrivacyMode().then((mode) => {
            const next = mode === "air-gapped" ? "hybrid" : "air-gapped";
            return api.setPrivacyMode(next);
          }).catch(() => undefined);
          break;
        }
        case "welcome-prompt":
          if (typeof detail.text === "string" && detail.text.trim()) onPrompt(detail.text);
          break;
      }
    };
    window.addEventListener("beichen:wave4-command", onCommand);
    const stopLoop = window.beichen.reliability?.onLoopTripped((payload) => setLoopEvent(payload));
    const stopReceipt = window.beichen.reliability?.onReceiptReady((payload) => setLatestReceipt(payload));
    const stopEligible = window.beichen.skillDistiller?.onEligible((payload) => setSkillEligible(payload));
    return () => {
      window.removeEventListener("beichen:wave4-command", onCommand);
      stopLoop?.();
      stopReceipt?.();
      stopEligible?.();
    };
  }, [onOpenSettings, onPrompt]);

  return (
    <>
      {computeHudOpen ? (
        <Suspense fallback={null}>
          <DeferredComputeHudPopover open={computeHudOpen} locale={locale} onClose={() => setComputeHudOpen(false)} />
        </Suspense>
      ) : null}
      {xrayOpen ? (
        <Suspense fallback={null}>
          <DeferredContextXRayPopover open={xrayOpen} locale={locale} onClose={() => setXrayOpen(false)} />
        </Suspense>
      ) : null}
      {branchDagOpen ? (
        <Suspense fallback={null}>
          <DeferredBranchDagScrubber
            open={branchDagOpen}
            locale={locale}
            onClose={() => setBranchDagOpen(false)}
            onSwitched={onRefresh}
          />
        </Suspense>
      ) : null}
      {arenaOpen ? (
        <Suspense fallback={null}>
          <DeferredArenaTurnView
            open={arenaOpen}
            locale={locale}
            onClose={() => setArenaOpen(false)}
            onWinnerPicked={onRefresh}
          />
          <DeferredArenaComposerBar open={arenaOpen} locale={locale} onClose={() => setArenaOpen(false)} />
        </Suspense>
      ) : null}
      {loopEvent ? (
        <Suspense fallback={null}>
          <DeferredLoopBreakerBar locale={locale} event={loopEvent} onDismiss={() => setLoopEvent(null)} />
        </Suspense>
      ) : null}
      {latestReceipt ? (
        <Suspense fallback={null}>
          <DeferredReceiptBadge locale={locale} receipt={latestReceipt} />
        </Suspense>
      ) : null}
      {skillEligible ? (
        <Suspense fallback={null}>
          <DeferredSkillDistillBanner
            locale={locale}
            eligible={skillEligible}
            onOpenDialog={() => setDistillOpen(true)}
            onDismiss={() => setSkillEligible(null)}
          />
        </Suspense>
      ) : null}
      {distillOpen ? (
        <Suspense fallback={null}>
          <DeferredSkillDistillDialog open={distillOpen} locale={locale} onClose={() => setDistillOpen(false)} />
        </Suspense>
      ) : null}
    </>
  );
}

export default DeferredWave4Overlays;
