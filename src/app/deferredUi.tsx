import { lazy, useEffect, type ComponentProps, type ComponentType, type KeyboardEvent } from "react";
import type { Locale } from "../types";
import { WorkbenchDialog } from "../WorkbenchControls";
import { eagerLazy } from "./eagerLazy.ts";
import type { WorkbenchFileEditor } from "../WorkbenchFileEditor";
import type { WorkbenchReviewWorkspace } from "../WorkbenchReviewWorkspace";

/**
 * Non-first-paint UI of the shell. Each entry is its own chunk so the entry bundle stays under its
 * budget (tests/entry-bundle-budget.test.mjs & tests/arch-budgets.test.mjs). Settings + GeneralPage
 * warm immediately in parallel with bootstrap so cold Ctrl+, opens in <120 ms.
 */
const loadSettings = () => import("./SettingsPanel");
const loadSettingsGeneral = () => import("../settings/pages/GeneralPage.tsx");
const loadMissionControl = () => import("../MissionControl");
const loadWorktrees = () => import("../WorkbenchWorktrees");
const loadRewind = () => import("../WorkbenchRewind");
const loadSideChat = () => import("../SideChatPane");
const loadReviewCopy = () => import("../reviewCopy");
const loadFileEditor = () => Promise.all([import("../WorkbenchFileEditor"), loadReviewCopy()]);
const loadReviewWorkspace = () => Promise.all([import("../WorkbenchReviewWorkspace"), loadReviewCopy()]);
const loadTokenDrawer = () => import("./TokenDrawer");
const loadModals = () => import("./AppModals");
const loadCommandCenter = () => import("../WorkbenchCommandCenter");
const loadOutsideApprovals = () => import("../WorkbenchOutsideApprovalDock");
const loadShortcutSheet = () => import("../keyboard/ShortcutSheet");
const loadPlanApproval = () => import("../WorkbenchPlanApproval");
const loadMemoryPanel = () => import("../memory/MemoryPanel");
const loadAgentStudioPanel = () => import("../agents/AgentStudioPanel");
const loadCustomize = () => import("../customize/CustomizePage");
const loadEnvironmentPopover = () => import("../shell/EnvironmentPopover");
const loadApprovalDock = () => import("../WorkbenchApprovalDock");

/** Lazily split component that starts loading on warm() or first render, then settles synchronously once loaded (G1-LIVE-3). */
function warmableLazy<P extends object>(load: () => Promise<{ default: ComponentType<P> }>) {
  let loaded: { default: ComponentType<P> } | undefined;
  let pending: Promise<{ default: ComponentType<P> }> | undefined;
  const start = () => {
    if (!pending) {
      pending = load().then((mod) => (loaded = mod));
      pending.catch(() => undefined);
    }
    return pending;
  };
  const Component = lazy(() => (loaded
    ? { then: (resolve: (value: { default: ComponentType<P> }) => void) => resolve(loaded as { default: ComponentType<P> }) }
    : start()) as Promise<{ default: ComponentType<P> }>);
  return { Component, warm: start };
}

const settingsSlot = warmableLazy(loadSettings);
export const DeferredSettingsPanel = settingsSlot.Component;
export const DeferredFirstRun = lazy(() => import("../settings/FirstRun.tsx"));
export const DeferredMissionControl = lazy(() => loadMissionControl().then((module) => ({ default: module.MissionControl })));
export const DeferredForkDialog = lazy(() => loadWorktrees().then((module) => ({ default: module.WorkbenchForkDialog })));
export const DeferredManagedSessionDialog = lazy(() => loadWorktrees().then((module) => ({ default: module.WorkbenchManagedSessionDialog })));
export const DeferredLifecycle = lazy(() => loadWorktrees().then((module) => ({ default: module.WorkbenchLifecycle })));
export const DeferredWorktrees = lazy(() => loadWorktrees().then((module) => ({ default: module.WorkbenchWorktrees })));
export const DeferredRewind = lazy(() => loadRewind().then((module) => ({ default: module.WorkbenchRewind })));
export const DeferredSideChat = lazy(() => loadSideChat().then((module) => ({ default: module.SideChatPane })));

type WithLocale<T> = Omit<T, "text"> & { locale: Locale };
export const DeferredFileEditor = lazy(() => loadFileEditor().then(([module, copy]) => ({
  default: ({ locale, ...props }: WithLocale<ComponentProps<typeof WorkbenchFileEditor>>) =>
    <module.WorkbenchFileEditor {...props} text={copy.reviewText(locale)} />,
})));
export const DeferredReviewWorkspace = lazy(() => loadReviewWorkspace().then(([module, copy]) => ({
  default: (props: Omit<ComponentProps<typeof WorkbenchReviewWorkspace>, "text">) =>
    <module.WorkbenchReviewWorkspace {...props} text={copy.reviewText(props.locale)} />,
})));
export const DeferredAuthPromptModal = lazy(() => loadModals().then((module) => ({ default: module.AuthPromptModal })));
export const DeferredExtensionModal = lazy(() => loadModals().then((module) => ({ default: module.ExtensionModal })));
export const DeferredSecurityNoticeModal = lazy(() => loadModals().then((module) => ({ default: module.SecurityNoticeModal })));
export const DeferredCommandCenter = eagerLazy(() => loadCommandCenter().then((module) => module.WorkbenchCommandCenter));
export const DeferredOutsideApprovalDock = lazy(() => loadOutsideApprovals().then((module) => ({ default: module.WorkbenchOutsideApprovalDock })));
export const DeferredShortcutSheet = lazy(() => loadShortcutSheet().then((module) => ({ default: module.ShortcutSheet })));
const loadPermissions = () => import("../WorkbenchPermissions");
export const DeferredPermissions = eagerLazy(() => loadPermissions().then((module) => module.WorkbenchPermissions));
export const DeferredShellRestriction = eagerLazy(() => loadPermissions().then((module) => module.WorkbenchShellRestriction));
export const DeferredMentions = lazy(() => import("../WorkbenchMentionViews").then((module) => ({ default: module.WorkbenchMentions })));
export const DeferredReferenceChips = lazy(() => import("../WorkbenchMentionViews").then((module) => ({ default: module.WorkbenchReferenceChips })));
export const DeferredFindBar = lazy(() => import("../shell/FindBar").then((module) => ({ default: module.FindBar })));
export const DeferredTokenDrawer = lazy(() => loadTokenDrawer().then((module) => ({ default: module.TokenDrawer })));
export const DeferredConnectionCard = lazy(() => import("../shell/ConnectionCard"));
export const DeferredPlanApproval = lazy(() => loadPlanApproval().then((module) => ({ default: module.WorkbenchPlanApproval })));
export const DeferredMemoryPanel = lazy(loadMemoryPanel);
export const DeferredAgentStudioPanel = lazy(loadAgentStudioPanel);
export const DeferredCustomizePage = lazy(loadCustomize);
export const DeferredEnvironmentPopover = lazy(() => loadEnvironmentPopover().then((module) => ({ default: module.EnvironmentPopover })));
export const DeferredApprovalDock = lazy(() => loadApprovalDock().then((module) => ({ default: module.WorkbenchApprovalDock })));

// Wave 3 arch-refactor lazy shell hosts: keep non-first-paint surfaces & copy tables off the entry graph (<410 KB).
export const DeferredAttention = lazy(() => import("../WorkbenchAttention").then((module) => ({ default: module.WorkbenchAttention })));
export const DeferredSlashMenu = lazy(() => import("../WorkbenchSlashMenu").then((module) => ({ default: module.WorkbenchSlashMenu })));
export const DeferredComposerSuggestion = lazy(() => import("../WorkbenchComposerSuggestion").then((module) => ({ default: module.WorkbenchComposerSuggestion })));
export const DeferredTranscriptHost = lazy(() => import("./hooks/DeferredTranscriptHost").then((module) => ({ default: module.DeferredTranscriptHost })));
export const DeferredFindBarHost = lazy(() => import("./hooks/DeferredFindBarHost").then((module) => ({ default: module.DeferredFindBarHost })));
export const DeferredInspectorHost = eagerLazy(() => import("./hooks/DeferredInspectorHost").then((module) => module.DeferredInspectorHost));
export const DeferredSecondaryViews = lazy(() => import("./hooks/DeferredSecondaryViews").then((module) => ({ default: module.DeferredSecondaryViews })));
export const DeferredCommandCenterHost = lazy(() => import("./hooks/DeferredCommandCenterHost").then((module) => ({ default: module.DeferredCommandCenterHost })));
export const DeferredModalsHost = lazy(() => import("./hooks/DeferredModalsHost").then((module) => ({ default: module.DeferredModalsHost })));
export const DeferredModelPopover = eagerLazy(() => import("./hooks/ModelReasoningPopover").then((module) => module.ModelReasoningPopover));

// Wave 4 ("Next-Era Supremacy") 100% lazy overlays & surfaces (entry static bundle strictly < 410 KB).
export const DeferredWave4Overlays = lazy(() => import("./hooks/DeferredWave4Overlays"));
export const DeferredComputeHudPopover = lazy(() => import("../computeHud/ComputeHudPopover"));
export const DeferredContextXRayPopover = lazy(() => import("../contextXray/ContextXRayPopover"));
export const DeferredBranchDagScrubber = lazy(() => import("../branchDag/BranchDagScrubber"));
export const DeferredArenaTurnView = lazy(() => import("../arena/ArenaTurnView"));
export const DeferredArenaComposerBar = lazy(() => import("../arena/ArenaComposerBar"));
export const DeferredLoopBreakerBar = lazy(() => import("../reliability/LoopBreakerBar"));
export const DeferredReceiptBadge = lazy(() => import("../reliability/ReceiptBadge"));
export const DeferredSkillDistillBanner = lazy(() => import("../skills/SkillDistillBanner"));
export const DeferredSkillDistillDialog = lazy(() => import("../skills/SkillDistillDialog"));
export const DeferredWelcomeStudioCanvas = lazy(() => import("../welcome/WelcomeStudioCanvas"));
export const DeferredPrefillHairline = lazy(() => import("../streaming/PrefillHairline"));

const PRIORITY_PREFETCH: Array<() => Promise<unknown>> = [
  () => settingsSlot.warm(),
  loadSettingsGeneral,
  loadCommandCenter,
];
const PREFETCH: Array<() => Promise<unknown>> = [loadApprovalDock, loadModals, loadEnvironmentPopover];

let settingsWarmStarted = false;
/** Warm Settings Center + default GeneralPage chunks immediately on boot, hover/focus, or shortcut intent. */
export function prefetchSettings() {
  settingsWarmStarted = true;
  void settingsSlot.warm().catch(() => undefined);
  void loadSettingsGeneral().catch(() => undefined);
}

/** Register more deferred chunks to warm after first paint (each loader is called at most once). */
export function prefetchWhenIdle(...loaders: Array<() => Promise<unknown>>) {
  for (const loader of loaders) if (!PREFETCH.includes(loader) && !PRIORITY_PREFETCH.includes(loader)) PREFETCH.push(loader);
}

type IdleWindow = Window & {
  requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
  cancelIdleCallback?: (handle: number) => void;
};

/**
 * Warms Settings + GeneralPage immediately on mount (in parallel with bootstrap IPC so cold Ctrl+,
 * settles in <120 ms), and defers light secondary chunks until well after first paint.
 */
export function useDeferredUiPrefetch(enabled: boolean) {
  useEffect(() => {
    if (settingsWarmStarted) return;
    const timer = window.setTimeout(() => {
      prefetchSettings();
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!enabled) return;
    const host = window as IdleWindow;
    let cancelled = false;
    let handle = 0;
    let index = 0;
    const schedule = () => {
      if (cancelled || index >= PREFETCH.length) return;
      handle = host.requestIdleCallback ? host.requestIdleCallback(run, { timeout: 4_000 }) : window.setTimeout(run, 1_500);
    };
    const run = () => {
      if (cancelled) return;
      const loader = PREFETCH[index++];
      void loader().catch(() => undefined).finally(schedule);
    };
    const start = window.setTimeout(() => {
      if (cancelled) return;
      void Promise.allSettled(PRIORITY_PREFETCH.map((loader) => loader())).finally(() => {
        if (!cancelled) handle = window.setTimeout(schedule, 2_500);
      });
    }, 50);
    return () => {
      cancelled = true;
      window.clearTimeout(start);
      if (host.cancelIdleCallback) host.cancelIdleCallback(handle);
      else window.clearTimeout(handle);
    };
  }, [enabled]);
}

const LOADING_COPY = {
  zh: { settings: "正在打开设置…", close: "关闭设置", dialog: "正在打开…", missionControl: "正在读取 Mission Control…" },
  en: { settings: "Opening settings…", close: "Close settings", dialog: "Opening…", missionControl: "Loading Mission Control…" },
} as const;

export function deferredUiCopy(locale: Locale) {
  return LOADING_COPY[locale];
}

export function SettingsLoading({ locale, onClose }: { locale: Locale; onClose: () => void }) {
  const copy = LOADING_COPY[locale];
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    onClose();
  };
  return (
    <div className="settings-layer" onMouseDown={onClose} onKeyDown={onKeyDown}>
      <section className="settings-panel settings-loading" role="dialog" aria-modal="true" aria-label={copy.settings} aria-busy="true"
        tabIndex={-1} ref={(node) => node?.focus({ preventScroll: true })} onMouseDown={(event) => event.stopPropagation()}>
        <p className="wb-empty" role="status">{copy.settings}</p>
      </section>
    </div>
  );
}

export function CommandCenterLoading({ label, close, locale }: { label: string; close: () => void; locale: Locale }) {
  return <WorkbenchDialog label={label} close={close} className="wb-command-center">
    <p className="wb-empty" role="status" tabIndex={-1} ref={(node) => node?.focus({ preventScroll: true })}>{LOADING_COPY[locale].dialog}</p>
  </WorkbenchDialog>;
}

export function DialogLoading({ locale }: { locale: Locale }) {
  return <div className="modal-backdrop" aria-busy="true"><p className="wb-empty" role="status">{LOADING_COPY[locale].dialog}</p></div>;
}
