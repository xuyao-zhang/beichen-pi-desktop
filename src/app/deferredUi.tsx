import { lazy, useEffect, type ComponentProps, type ComponentType, type KeyboardEvent } from "react";
import type { Locale } from "../types";
import { WorkbenchDialog } from "../WorkbenchControls";
import { eagerLazy } from "./eagerLazy.ts";
import type { WorkbenchFileEditor } from "../WorkbenchFileEditor";
import type { WorkbenchReviewWorkspace } from "../WorkbenchReviewWorkspace";

/**
 * Non-first-paint UI of the shell. Each entry is its own chunk so the entry bundle stays under its
 * budget (tests/entry-bundle-budget.test.mjs); a visible loading state covers the first open, and
 * the chunks are warmed once the window is idle so later opens are instant.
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
// First-run setup (round 4): language and theme, a model, a project folder.
export const DeferredFirstRun = lazy(() => import("../settings/FirstRun.tsx"));
export const DeferredMissionControl = lazy(() => loadMissionControl().then((module) => ({ default: module.MissionControl })));
export const DeferredForkDialog = lazy(() => loadWorktrees().then((module) => ({ default: module.WorkbenchForkDialog })));
export const DeferredManagedSessionDialog = lazy(() => loadWorktrees().then((module) => ({ default: module.WorkbenchManagedSessionDialog })));
export const DeferredLifecycle = lazy(() => loadWorktrees().then((module) => ({ default: module.WorkbenchLifecycle })));
export const DeferredWorktrees = lazy(() => loadWorktrees().then((module) => ({ default: module.WorkbenchWorktrees })));
export const DeferredRewind = lazy(() => loadRewind().then((module) => ({ default: module.WorkbenchRewind })));
export const DeferredSideChat = lazy(() => loadSideChat().then((module) => ({ default: module.SideChatPane })));
// Review panels take their copy from their own chunk, so the full review dictionary stays out of the entry bundle.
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
// Ctrl+K works from the first frame: the command center chunk loads with the shell and then renders without a fallback.
export const DeferredCommandCenter = eagerLazy(() => loadCommandCenter().then((module) => module.WorkbenchCommandCenter));
// Shown only while an outside-Worktree approval is pending; the chunk loads with the session.
export const DeferredOutsideApprovalDock = lazy(() => loadOutsideApprovals().then((module) => ({ default: module.WorkbenchOutsideApprovalDock })));
// The Ctrl+/ cheat sheet, generated from the keymap (src/keyboard/workbenchKeymap.ts).
export const DeferredShortcutSheet = lazy(() => loadShortcutSheet().then((module) => ({ default: module.ShortcutSheet })));
// The composer's permission control and the shell restriction note load with the shell (their copy is the approval dictionary).
const loadPermissions = () => import("../WorkbenchPermissions");
export const DeferredPermissions = eagerLazy(() => loadPermissions().then((module) => module.WorkbenchPermissions));
export const DeferredShellRestriction = eagerLazy(() => loadPermissions().then((module) => module.WorkbenchShellRestriction));
// Ctrl+F: find in the conversation (opens on demand).
export const DeferredMentions = lazy(() => import("../WorkbenchMentionViews").then((module) => ({ default: module.WorkbenchMentions })));
export const DeferredReferenceChips = lazy(() => import("../WorkbenchMentionViews").then((module) => ({ default: module.WorkbenchReferenceChips })));
export const DeferredFindBar = lazy(() => import("../shell/FindBar").then((module) => ({ default: module.FindBar })));
export const DeferredTokenDrawer = lazy(() => loadTokenDrawer().then((module) => ({ default: module.TokenDrawer })));
// The in-session Plan card (r3-safety); prefetched when idle so a submitted plan shows at once.
export const DeferredConnectionCard = lazy(() => import("../shell/ConnectionCard"));
export const DeferredPlanApproval = lazy(() => loadPlanApproval().then((module) => ({ default: module.WorkbenchPlanApproval })));
export const DeferredMemoryPanel = lazy(loadMemoryPanel);
export const DeferredAgentStudioPanel = lazy(loadAgentStudioPanel);

const PRIORITY_PREFETCH: Array<() => Promise<unknown>> = [
  () => settingsSlot.warm(),
  loadSettingsGeneral,
  loadCommandCenter,
];
const PREFETCH: Array<() => Promise<unknown>> = [loadShortcutSheet, loadWorktrees, loadMissionControl, loadRewind, loadSideChat, loadFileEditor, loadReviewWorkspace, loadTokenDrawer, loadModals, loadPlanApproval];

/** Warm Settings Center + default GeneralPage chunks immediately on hover/focus or shortcut intent. */
export function prefetchSettings() {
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

/** Warms Settings & Command Center right after first paint (~150 ms) for instant <120 ms open, then warms remaining chunks while idle. */
export function useDeferredUiPrefetch(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    const host = window as IdleWindow;
    let cancelled = false;
    let handle = 0;
    let index = 0;
    const schedule = () => {
      if (cancelled || index >= PREFETCH.length) return;
      handle = host.requestIdleCallback ? host.requestIdleCallback(run, { timeout: 2_500 }) : window.setTimeout(run, 250);
    };
    const run = () => {
      if (cancelled) return;
      const loader = PREFETCH[index++];
      void loader().catch(() => undefined).finally(schedule);
    };
    let priorityWarmed = false;
    const warmPriority = () => {
      if (cancelled || priorityWarmed) return;
      priorityWarmed = true;
      void Promise.allSettled(PRIORITY_PREFETCH.map((loader) => loader())).finally(schedule);
    };
    let raf = 0;
    const start = window.setTimeout(() => {
      if (cancelled) return;
      warmPriority();
    }, 0);
    raf = window.requestAnimationFrame(() => {
      if (cancelled) return;
      warmPriority();
    });
    return () => {
      cancelled = true;
      window.clearTimeout(start);
      window.cancelAnimationFrame(raf);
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

/** The Settings layer while its chunk loads: same frame and position as the panel, announced to screen readers. */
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

/** The command center frame while its chunk loads (normally prefetched, so this is rarely seen). */
export function CommandCenterLoading({ label, close, locale }: { label: string; close: () => void; locale: Locale }) {
  return <WorkbenchDialog label={label} close={close} className="wb-command-center">
    <p className="wb-empty" role="status" tabIndex={-1} ref={(node) => node?.focus({ preventScroll: true })}>{LOADING_COPY[locale].dialog}</p>
  </WorkbenchDialog>;
}

/** A dialog-sized placeholder for lazily loaded modal dialogs. */
export function DialogLoading({ locale }: { locale: Locale }) {
  return <div className="modal-backdrop" aria-busy="true"><p className="wb-empty" role="status">{LOADING_COPY[locale].dialog}</p></div>;
}

// Round 4 shell: the Customize page and the title-bar environment popover are their own chunks.
const loadCustomize = () => import("../customize/CustomizePage");
const loadEnvironmentPopover = () => import("../shell/EnvironmentPopover");
export const DeferredCustomizePage = lazy(loadCustomize);
export const DeferredEnvironmentPopover = lazy(() => loadEnvironmentPopover().then((module) => ({ default: module.EnvironmentPopover })));
prefetchWhenIdle(loadEnvironmentPopover, loadCustomize);
