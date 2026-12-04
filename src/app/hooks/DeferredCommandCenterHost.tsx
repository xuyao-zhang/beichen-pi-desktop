import { Suspense, type RefObject } from "react";
import { CommandCenterLoading, DeferredCommandCenter } from "../deferredUi";
import type { WorkbenchCommand } from "../../WorkbenchControls";
import { useCommandWorktrees, type CheckoutRequest } from "../../workbenchCommandWorktrees";
import { useWorkbenchSessions } from "../../workbenchData";
import { shortcutText, type ShortcutBinding } from "../../keyboard/workbenchKeymap.ts";
import { reviewLabels } from "../../reviewLabels.ts";
import { paneTitles } from "../../shell/paneTitles";
import { workspaceIndexTitle } from "../../workspaceIndexApi";
import { attentionCopy } from "../../sessionAttentionCopy";
import type { WorkbenchText } from "../../workbenchCopy";
import type { ConfigureTab, InspectorTab, WorkbenchLayout, WorkbenchPane, WorkbenchView } from "../../workbenchState";
import type { CodeReviewPanelIntent } from "../../workbenchCodeReviewTypes";
import type { Locale, PerformanceProfile, ProfileId, SessionInfo, WindowConfig, WorkbenchSessionTree } from "../../types";
import type { CustomizeTab } from "../../customize/CustomizePage";
import type { PluginCommandContribution } from "../../plugins/pluginTypes";
import { SHORTCUTS_TITLE } from "./appHelpers";

export function DeferredCommandCenterHost({
  open,
  close,
  locale,
  wb,
  shell,
  config,
  workbench,
  workbenchLayout,
  workbenchRevision,
  workbenchTone,
  workbenchTree,
  sessionTitle,
  sessions,
  profiles,
  busy,
  isStreaming,
  messagesCount,
  macKeys,
  shortcuts,
  commandQuery,
  setCommandQuery,
  indexScope,
  maxPane,
  focusedPaneRef,
  compactDensity,
  canCreateManaged,
  lifecycleApi,
  worktreesAvailable,
  reviewFilesAvailable,
  reviewChangesAvailable,
  documentsApi,
  workspaceIndex,
  workbenchRules,
  skillLibraryApi,
  ecosystemApi,
  ecosystemTitle,
  worktreeArchiveApi,
  rewindAvailable,
  browserAvailable,
  browserVerification,
  webSettings,
  operatorApi,
  artifactsAvailable,
  gitPublishApi,
  sideChatApi,
  terminalApi,
  missionAvailable,
  missionVisible,
  automationLabel,
  workflowLabel,
  attentionCount,
  pluginRuntime,
  pluginCommands,
  insertPluginCommand,
  focusComposer,
  newSession,
  requestManagedSession,
  setSettingsOpen,
  openSettingsTab,
  setLocale,
  setCustomizeTab,
  setView,
  toggleNavigation,
  toggleInspector,
  openInspectorTab,
  setCodeReviewIntent,
  showRewind,
  showSideChat,
  focusTerminal,
  toggleMaxPane,
  restorePanel,
  requestWorkbenchFork,
  compactSession,
  jumpToAttention,
  markAllSessionsRead,
  openUsage,
  applyProfile,
  toggleWorkbenchTone,
  toggleDensity,
  stopRun,
  setShortcutSheetOpen,
  selectSession,
  setCheckoutRequest,
  openIndexSource,
}: {
  open: boolean;
  close: () => void;
  locale: Locale;
  wb: WorkbenchText;
  shell: { customize: string; responseProfile: string };
  config: WindowConfig;
  workbench: boolean;
  workbenchLayout: WorkbenchLayout;
  workbenchRevision: number;
  workbenchTone: "charcoal" | "parchment";
  workbenchTree: WorkbenchSessionTree | null;
  sessionTitle: string;
  sessions: SessionInfo[];
  profiles: PerformanceProfile[];
  busy: boolean;
  isStreaming: boolean;
  messagesCount: number;
  macKeys: boolean;
  shortcuts: readonly ShortcutBinding[];
  commandQuery: string;
  setCommandQuery: (query: string) => void;
  indexScope: string;
  maxPane: WorkbenchPane | null;
  focusedPaneRef: RefObject<WorkbenchPane>;
  compactDensity: boolean;
  canCreateManaged: boolean;
  lifecycleApi?: typeof window.beichen.workspaceLifecycle;
  worktreesAvailable: boolean;
  reviewFilesAvailable: boolean;
  reviewChangesAvailable: boolean;
  documentsApi?: typeof window.beichen.documents;
  workspaceIndex?: typeof window.beichen.workspaceIndex;
  workbenchRules?: typeof window.beichen.rules;
  skillLibraryApi?: typeof window.beichen.skills;
  ecosystemApi?: typeof window.beichen.ecosystem;
  ecosystemTitle: string;
  worktreeArchiveApi?: typeof window.beichen.worktreeArchives;
  rewindAvailable: boolean;
  browserAvailable: boolean;
  browserVerification?: typeof window.beichen.browserVerification;
  webSettings?: typeof window.beichen.webSettings;
  operatorApi?: typeof window.beichen.operator;
  artifactsAvailable: boolean;
  gitPublishApi?: typeof window.beichen.gitPublish;
  sideChatApi?: typeof window.beichen.sideChat;
  terminalApi?: typeof window.beichen.terminal;
  missionAvailable: boolean;
  missionVisible: boolean;
  automationLabel?: string;
  workflowLabel?: string;
  attentionCount: number;
  pluginRuntime: typeof import("../../plugins/pluginRuntime") | null;
  pluginCommands: readonly PluginCommandContribution[];
  insertPluginCommand: (command: PluginCommandContribution, args?: string) => void;
  focusComposer: () => void;
  newSession: () => Promise<void>;
  requestManagedSession: () => void;
  setSettingsOpen: (open: boolean) => void;
  openSettingsTab: (tab: string) => void;
  setLocale: (next: Locale) => void;
  setCustomizeTab: (tab: CustomizeTab) => void;
  setView: (view: WorkbenchView) => void;
  toggleNavigation: () => void;
  toggleInspector: () => void;
  openInspectorTab: (tab: InspectorTab | ConfigureTab) => void;
  setCodeReviewIntent: (next: { scope: string; request: CodeReviewPanelIntent } | undefined) => void;
  showRewind: () => void;
  showSideChat: () => void;
  focusTerminal: () => void;
  toggleMaxPane: (pane: WorkbenchPane) => void;
  restorePanel: () => void;
  requestWorkbenchFork: (entryId: string) => Promise<void>;
  compactSession: () => Promise<boolean>;
  jumpToAttention: () => void;
  markAllSessionsRead: () => void;
  openUsage: () => void;
  applyProfile: (profile: ProfileId) => void;
  toggleWorkbenchTone: () => void;
  toggleDensity: () => void;
  stopRun: () => Promise<void>;
  setShortcutSheetOpen: (open: boolean) => void;
  selectSession: (session: SessionInfo) => Promise<void>;
  setCheckoutRequest: (request: CheckoutRequest | null) => void;
  openIndexSource: (location: { path: string }) => void;
}) {
  const commandSessions = useWorkbenchSessions(workbench && open, sessions, commandQuery, false, workbenchRevision);
  const commandWorktrees = useCommandWorktrees(lifecycleApi, open, indexScope);
  const review = reviewLabels(locale);
  const titles = paneTitles[locale];
  const attentionText = attentionCopy(locale);

  const documentTitle = locale === "zh" ? "文档预览" : "Document preview";
  const codeReviewTitle = locale === "zh" ? "代码审查" : "Code review";
  const rulesTitle = locale === "zh" ? "规则" : "Instructions";
  const skillsTitle = locale === "zh" ? "技能" : "Skills";
  const archiveTitle = locale === "zh" ? "工作树归档" : "Worktree archives";
  const webSettingsLabel = locale === "zh" ? "Web 来源" : "Web evidence";
  const operatorLabel = locale === "zh" ? "问答与任务" : "Questions and tasks";
  const gitPublishLabel = locale === "zh" ? "Git 发布" : "Git publication";
  const terminalLabel = locale === "zh" ? "终端" : "Terminal";

  const commandActions: WorkbenchCommand[] = [
    { id: "composer", label: wb.focusComposer, action: focusComposer },
    ...(busy ? [] : [{ id: "new-session", label: wb.newSession, shortcut: shortcutText("new-session", macKeys, shortcuts), action: () => void newSession() }]),
    ...(!busy && canCreateManaged ? [{ id: "new-managed", label: wb.newManagedSession, action: requestManagedSession }] : []),
    { id: "new-window", label: wb.newWindow, action: () => void window.beichen.newWindow() },
    { id: "settings", label: wb.settings, shortcut: shortcutText("settings", macKeys, shortcuts), action: () => setSettingsOpen(true) },
    { id: "settings-appearance", label: locale === "zh" ? "外观设置：主题、字体" : "Appearance: theme and fonts", action: () => openSettingsTab("appearance") },
    { id: "settings-keyboard", label: locale === "zh" ? "自定义键盘快捷键" : "Customize keyboard shortcuts", action: () => openSettingsTab("keyboard") },
    { id: "language", label: locale === "zh" ? "切换界面语言为 English" : "Switch the language to 中文", action: () => setLocale(locale === "zh" ? "en" : "zh") },
    { id: "model", label: wb.chooseModel, action: () => openSettingsTab("models") },
    { id: "plugins", label: wb.extensions, action: () => openSettingsTab("plugins") },
    ...(pluginRuntime?.pluginCommandActions(pluginCommands, locale, insertPluginCommand, () => { setCustomizeTab("plugins"); setView("customize"); }) ?? []),
    { id: "navigation", label: workbenchLayout.navigation ? wb.hideNavigation : wb.showNavigation, action: toggleNavigation },
    { id: "inspector", label: workbenchLayout.inspector ? wb.hideInspector : wb.showInspector, action: () => { setView("code"); toggleInspector(); } },
    ...(worktreesAvailable ? [{ id: "worktrees", label: wb.worktrees, action: () => openInspectorTab("worktrees") }] : []),
    ...(reviewFilesAvailable ? [{ id: "files", label: review.files, action: () => openInspectorTab("files") }] : []),
    ...(documentsApi ? [{ id: "documents", label: documentTitle, action: () => openInspectorTab("documents") }] : []),
    ...(reviewChangesAvailable ? [{ id: "changes", label: review.changes, action: () => openInspectorTab("changes") }] : []),
    ...(reviewChangesAvailable && window.beichen.codeReview ? [{
      id: "code-review", label: codeReviewTitle, detail: "/code-review",
      action: () => {
        setCodeReviewIntent({ scope: indexScope, request: { mode: "all", instruction: "", requestId: crypto.randomUUID() } });
        openInspectorTab("changes");
      },
    }] : []),
    ...(workspaceIndex ? [{ id: "index", label: workspaceIndexTitle(locale), action: () => openInspectorTab("index") }] : []),
    ...(workbenchRules ? [{ id: "rules", label: rulesTitle, action: () => openInspectorTab("rules") }] : []),
    ...(skillLibraryApi ? [{ id: "skills", label: skillsTitle, action: () => openInspectorTab("skills") }] : []),
    ...(ecosystemApi ? [{ id: "ecosystem", label: ecosystemTitle, action: () => openInspectorTab("ecosystem") }] : []),
    ...(worktreeArchiveApi ? [{ id: "archives", label: archiveTitle, action: () => openInspectorTab("archives") }] : []),
    ...(rewindAvailable ? [{ id: "rewind", label: titles.rewind, detail: "/rewind", shortcut: "Esc Esc", action: showRewind }] : []),
    ...(browserAvailable ? [{ id: "browser", label: titles.browser, action: () => openInspectorTab("browser") }] : []),
    ...(browserVerification ? [{ id: "browser-verification", label: titles.browserVerification, action: () => openInspectorTab("browser-verification") }] : []),
    ...(webSettings ? [{ id: "web", label: webSettingsLabel, detail: wb.settings, action: () => openSettingsTab("web") }] : []),
    { id: "customize", label: shell.customize, action: () => setView("customize") },
    ...(operatorApi ? [{ id: "operator", label: operatorLabel, detail: "/grill-me", action: () => openInspectorTab("operator") }] : []),
    ...(artifactsAvailable ? [{ id: "artifacts", label: titles.artifacts, action: () => openInspectorTab("artifacts") }] : []),
    ...(gitPublishApi ? [{ id: "publish", label: gitPublishLabel, detail: "commit · push · PR · CI", action: () => openInspectorTab("publish") }] : []),
    ...(sideChatApi ? [{ id: "side-chat", label: titles.sideChatOpen, detail: "/btw", shortcut: shortcutText("side-chat", macKeys, shortcuts), action: () => showSideChat() }] : []),
    ...(terminalApi ? [{ id: "terminal", label: terminalLabel, shortcut: shortcutText("terminal", macKeys, shortcuts), action: focusTerminal }] : []),
    { id: "maximize", label: maxPane ? wb.restore : wb.expand, shortcut: shortcutText("maximize", macKeys, shortcuts), action: () => toggleMaxPane(focusedPaneRef.current) },
    ...(workbenchLayout.closed.length ? [{ id: "restore-pane", label: wb.restoreClosed, shortcut: shortcutText("restore-pane", macKeys, shortcuts), action: restorePanel }] : []),
    ...(missionAvailable ? [{ id: "view", label: missionVisible ? wb.switchToCode : wb.switchToMission, shortcut: shortcutText("toggle-view", macKeys, shortcuts), action: () => setView(missionVisible ? "code" : "mission") }] : []),
    ...(automationLabel ? [{ id: "automation", label: automationLabel, action: () => setView("automation") }] : []),
    ...(workflowLabel ? [{ id: "workflows", label: workflowLabel, detail: "/plan · /swarm · /run-workflow", action: () => setView("workflow") }] : []),
    ...(!busy && workbenchTree?.leafId && window.beichen.forkWorkbenchSession ? [{
      id: "fork", label: wb.fork, detail: sessionTitle, action: () => { if (workbenchTree.leafId) void requestWorkbenchFork(workbenchTree.leafId); },
    }] : []),
    ...(!busy && messagesCount ? [{ id: "compact", label: wb.compactContext, action: () => void compactSession() }] : []),
    ...(attentionCount ? [
      { id: "attention-next", label: attentionText.next, shortcut: shortcutText("attention-next", macKeys, shortcuts), action: jumpToAttention },
      { id: "attention-read", label: attentionText.markAll, shortcut: shortcutText("mark-all-read", macKeys, shortcuts), action: markAllSessionsRead },
    ] : []),
    { id: "usage", label: wb.openUsage, action: () => { setView("code"); openUsage(); } },
    ...(workbench && !busy ? profiles.filter((profile) => profile.id !== config.profile).map((profile) => ({
      id: `profile-${profile.id}`,
      label: `${shell.responseProfile}: ${profile.labels?.[locale] ?? profile.label}`,
      detail: profile.subtitles?.[locale],
      action: () => applyProfile(profile.id),
    })) : []),
    { id: "theme", label: workbenchTone === "parchment" ? wb.charcoal : wb.parchment, action: toggleWorkbenchTone },
    { id: "locale", label: locale === "zh" ? "Switch to English" : "切换到中文", action: () => setLocale(locale === "zh" ? "en" : "zh") },
    { id: "density", label: compactDensity ? wb.comfortable : wb.compact, action: toggleDensity },
    ...(isStreaming ? [{ id: "stop", label: wb.stop, shortcut: shortcutText("stop", macKeys, shortcuts), action: () => void stopRun() }] : []),
    { id: "shortcuts", label: SHORTCUTS_TITLE[locale], shortcut: shortcutText("shortcuts", macKeys, shortcuts), action: () => setShortcutSheetOpen(true) },
  ];

  const commandResults = busy ? [] : commandSessions.sessions.slice(0, 30).map((session) => ({
    id: `session-${session.id}`, label: session.title, detail: session.cwd, action: () => void selectSession(session),
  }));

  const worktreeCommands = busy ? [] : commandWorktrees.map((item) => ({
    id: `worktree-${item.workspaceId}`, group: wb.worktrees, scope: "worktrees" as const,
    label: `${wb.checkoutWorktree} · ${item.title}`, detail: item.branch,
    action: () => { setCheckoutRequest({ scope: indexScope, workspaceId: item.workspaceId, nonce: Date.now() }); openInspectorTab("worktrees"); },
  }));

  return (
    <Suspense fallback={<CommandCenterLoading label={wb.commands} locale={locale} close={close} />}>
      <DeferredCommandCenter
        text={wb}
        locale={locale}
        actions={[...commandActions, ...worktreeCommands]}
        results={commandResults}
        query={commandQuery}
        busy={commandSessions.loading}
        onQuery={setCommandQuery}
        close={close}
        onSetting={(page) => openSettingsTab(page)}
        fileSearch={workspaceIndex ? (text) => workspaceIndex.search({ query: text, kinds: ["file"], limit: 12 })
          .then((result) => result.hits.flatMap((hit) => "path" in hit && hit.kind === "file" ? [hit.path] : [])) : undefined}
        onFile={reviewFilesAvailable ? (path) => openIndexSource({ path }) : undefined}
      />
    </Suspense>
  );
}
