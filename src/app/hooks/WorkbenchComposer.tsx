import { lazy, Suspense, type Dispatch, type KeyboardEvent, type RefObject, type SetStateAction } from "react";
import {
  ArrowUp, AtSign, CornerDownLeft, FileCode2, FileText, MessageSquare, Paperclip,
  Plus, Sparkles, Square, SquareSlash, X,
} from "lucide-react";
import type { Translate } from "../../App";
import { formatContextShare } from "../../contextFormat";
import { ContextRing } from "../../shell/ContextRing";
import { ShellMenuButton } from "../../shell/ShellMenu";
import type { ShellCopy } from "../../shell/shellCopy";
import { paneTitles } from "../../shell/paneTitles";
import type { WorkbenchMentionDraft } from "../../workbenchMentionState";
import type { IndexHit } from "../../../electron/indexing/contracts";
import type { WorkbenchPermissionMode, WorkbenchPermissionStatus } from "../../permissionTypes";
import type { WorkbenchText } from "../../workbenchCopy";
import { shortcutText } from "../../keyboard/workbenchKeymap.ts";
import { withSendKeyHint } from "../../settings/sendKey.ts";
import { UndoNotice } from "../../composer/UndoNotice";
import type { SteeringQueue } from "../../sessionControlsTypes";
import type { ConfigureTab, InspectorTab } from "../../workbenchState";
import { eagerLazy } from "../eagerLazy.ts";
import { isTerminalBackendStatus } from "../../uiUtils";
import {
  DeferredApprovalDock, DeferredComposerSuggestion, DeferredConnectionCard, DeferredMentions,
  DeferredOutsideApprovalDock, DeferredPermissions, DeferredPlanApproval, DeferredReferenceChips,
  DeferredShellRestriction, DeferredSlashMenu, DeferredTokenDrawer,
} from "../deferredUi";
import type { PlanDecision } from "../../WorkbenchPlanApproval";
import type {
  Attachment, BootstrapData, ContextReport, ExtensionDialog, Locale, MessageUsage,
  ModelInfo, SessionStats, WindowConfig,
} from "../../types";
import { MAX_ATTACHMENTS } from "./appHelpers";
import { ModelReasoningControl } from "./ModelReasoningControl";
import { queuedCount } from "./steeringHelpers";

const ProjectReferenceChips = lazy(() => import("../../ProjectReferenceChips").then((module) => ({ default: module.ProjectReferenceChips })));
const WorkbenchRunContextBar = lazy(() => import("../../WorkbenchRunContextBar").then((module) => ({ default: module.WorkbenchRunContextBar })));
const WorkbenchSteeringQueue = lazy(() => import("../../WorkbenchSteeringQueue").then((module) => ({ default: module.WorkbenchSteeringQueue })));
const WorkbenchQuoteChips = eagerLazy(() => import("../../WorkbenchTranscriptQuote").then((module) => module.WorkbenchQuoteChips));
const DeferredOperatorInline = lazy(() => import("../../WorkbenchOperatorPanel").then((module) => ({ default: module.WorkbenchOperatorPanel })));

const STEER_PLACEHOLDER = {
  zh: "Enter 发送纠偏指引 · Shift+Enter 换行 · Esc 停止",
  en: "Enter adds guidance for the next step · Shift+Enter for a new line · Esc stops",
} as const;

export interface WorkbenchComposerProps {
  locale: Locale;
  t: Translate;
  wb: WorkbenchText;
  shell: ShellCopy;
  config: WindowConfig;
  bootstrap: BootstrapData;
  prefs: Record<string, any>;
  workbench: boolean;
  chatSurface: boolean;
  fullCode: boolean;
  empty: boolean;
  modelReady: boolean;
  macKeys: boolean;
  shortcuts: any;
  indexScope: string;
  input: string;
  setInput: (next: string | ((input: string) => string)) => void;
  composerDraft: WorkbenchMentionDraft;
  composerRef: RefObject<HTMLTextAreaElement | null>;
  fileInputRef: RefObject<HTMLInputElement | null>;
  composerComposingRef: RefObject<boolean>;
  attachments: Attachment[];
  attachmentsRef: RefObject<Attachment[]>;
  replaceAttachments: (next: Attachment[]) => void;
  universalAttachments: UniversalAttachment[];
  universalAttachmentsRef: RefObject<UniversalAttachment[]>;
  replaceUniversalAttachments: (next: UniversalAttachment[]) => void;
  appendUniversalAttachments: (items: UniversalAttachment[]) => void;
  pendingAttachmentCount: number;
  pendingAttachmentCountRef: RefObject<number>;
  pendingQuotes: any[];
  removeTranscriptQuote: (quote: any) => void;
  undoNotice: any;
  backendStatus: { state: string; message?: string };
  switching: boolean;
  stopping: boolean;
  rewinding: boolean;
  routeRestoring: boolean;
  isStreaming: boolean;
  isCompacting: boolean;
  dockedApproval: ExtensionDialog | null;
  planDialog: ExtensionDialog | null;
  permissionStatus: WorkbenchPermissionStatus | null;
  setExtensionDialog: Dispatch<SetStateAction<ExtensionDialog | null>>;
  respondToExtension: (response: Record<string, unknown>) => Promise<void>;
  decidePlan: (decision: PlanDecision, feedback: string) => Promise<void>;
  operatorApi?: typeof window.beichen.operator;
  operatorInspectorVisible: boolean;
  outsideApprovalApi?: typeof window.beichen.outsideApprovals;
  workspaceIndex?: typeof window.beichen.workspaceIndex;
  slashCodeSurface: boolean;
  documentsApi?: typeof window.beichen.documents;
  composerAssistApi?: any;
  runContextApi?: typeof window.beichen.runContext;
  runContext: { context: any; failure?: unknown; refresh: () => void };
  projectRefs: { references: any[]; remove: (index: number) => void };
  steeringQueue: SteeringQueue;
  onEditQueuedItem: (index: number) => void;
  onRemoveItem: (index: number) => void;
  onEditQueuedAll: () => void;
  slash: any;
  mentions: any;
  composerGhost: any;
  composerSuggestion: any;
  onComposerKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  receiveComposerFiles: (files: File[]) => void;
  addAttachments: (files: File[] | null) => Promise<void>;
  openIndexTarget: (target: IndexHit, scope: string) => Promise<void>;
  openInspectorTab: (tab: InspectorTab | ConfigureTab) => void;
  openSettingsTab: (tab: string) => void;
  changePermissionMode: (mode: WorkbenchPermissionMode) => Promise<void>;
  restartWith: (patch: Partial<WindowConfig>, options?: { background?: boolean }) => Promise<boolean>;
  engineModels: ModelInfo[];
  activeModel?: ModelInfo;
  thinkingOptions: string[];
  thinkingLevel: string;
  onModel: (provider: string, modelId: string) => void;
  onThinking: (level: string) => void;
  tokenRate: number;
  contextPercent: number | null;
  contextTokens: number | null;
  contextWindow: number | null;
  contextMeter: string;
  contextReport: ContextReport | null;
  sessionStats: SessionStats | null;
  latestUsage?: MessageUsage;
  runTokens: number;
  runElapsed: number;
  rateHistory: number[];
  usageSource: "reported" | "estimated";
  autoCompactionEnabled: boolean;
  usagePin: number;
  sendPrompt: () => Promise<void>;
  stopRun: () => Promise<void>;
  focusComposer: () => void;
  setToast: Dispatch<SetStateAction<string | null>>;
}

export function WorkbenchComposer(p: WorkbenchComposerProps) {
  const {
    locale, t, wb, shell, config, bootstrap, prefs, workbench, chatSurface, fullCode, empty,
    modelReady, macKeys, shortcuts, indexScope, input, setInput, composerDraft, composerRef,
    fileInputRef, composerComposingRef, attachments, attachmentsRef, replaceAttachments,
    universalAttachments, universalAttachmentsRef, replaceUniversalAttachments,
    appendUniversalAttachments, pendingAttachmentCount, pendingAttachmentCountRef, pendingQuotes,
    removeTranscriptQuote, undoNotice, backendStatus, switching, stopping, rewinding,
    routeRestoring, isStreaming, isCompacting, dockedApproval, planDialog, permissionStatus,
    setExtensionDialog, respondToExtension, decidePlan, operatorApi, operatorInspectorVisible,
    outsideApprovalApi, workspaceIndex, slashCodeSurface, documentsApi, composerAssistApi,
    runContextApi, runContext, projectRefs, steeringQueue, onEditQueuedItem, onRemoveItem,
    onEditQueuedAll, slash, mentions, composerGhost, composerSuggestion, onComposerKeyDown,
    receiveComposerFiles, addAttachments, openIndexTarget, openInspectorTab, openSettingsTab,
    changePermissionMode, restartWith, engineModels, activeModel, thinkingOptions, thinkingLevel,
    onModel, onThinking, tokenRate, contextPercent, contextTokens, contextWindow, contextMeter,
    contextReport, sessionStats, latestUsage, runTokens, runElapsed, rateHistory, usageSource,
    autoCompactionEnabled, usagePin, sendPrompt, stopRun, focusComposer, setToast,
  } = p;

  const insertComposerText = (value: string) => {
    const field = composerRef.current;
    if (!field) return;
    field.focus();
    if (!document.execCommand("insertText", false, value)) setInput((current) => current + value);
  };
  const showRunStrip = Boolean(runContextApi && prefs["interface.runContext"]);
  const suggestions = workbench ? [t("suggestionCode1"), t("suggestionCode2"), t("suggestionCode3")] : [t("suggestionChat1"), t("suggestionChat2"), t("suggestionChat3")];
  const removeAttachmentText = locale === "zh" ? "移除附件" : "Remove attachment";
  const sendText = locale === "zh" ? "发送" : "Send";

  return (
    <div className="composer-zone">
      {workbench ? <UndoNotice offer={undoNotice.offer} locale={locale} shortcut={shortcutText("undo", macKeys, shortcuts)}
        onUndo={undoNotice.take} onDismiss={undoNotice.dismiss} /> : null}
      {isTerminalBackendStatus(backendStatus.state) && !switching ? <Suspense fallback={null}><DeferredConnectionCard locale={locale} message={backendStatus.message} onRestart={() => void restartWith({})} /></Suspense> : null}
      {dockedApproval ? <Suspense fallback={null}><DeferredApprovalDock key={dockedApproval.id} dialog={dockedApproval}
        locale={locale} mode={permissionStatus?.mode} onRespond={respondToExtension}
        onDenyWithNote={window.beichen.denyWorkbenchApproval ? async (note) => {
          await window.beichen.denyWorkbenchApproval!({ id: dockedApproval.id, comment: note });
          setExtensionDialog((current) => current?.id === dockedApproval.id ? null : current);
        } : undefined} /></Suspense> : null}
      {planDialog ? <Suspense fallback={null}><DeferredPlanApproval key={planDialog.id} dialog={planDialog} locale={locale} onDecide={decidePlan} /></Suspense> : null}
      {operatorApi && !operatorInspectorVisible ? <Suspense fallback={null}>
        <DeferredOperatorInline key={indexScope} api={operatorApi} locale={locale} scopeKey={indexScope} />
      </Suspense> : null}
      {outsideApprovalApi ? <Suspense fallback={null}><DeferredOutsideApprovalDock key={indexScope} api={outsideApprovalApi} locale={locale}
        scopeKey={indexScope} placement="composer" /></Suspense> : null}

      <div className={`composer ${isStreaming ? "streaming" : ""} ${workspaceIndex || slashCodeSurface ? "wb-mention-anchor" : ""}`}
        onDragOver={(event) => { if (!workbench || !event.dataTransfer.types.includes("Files")) return; event.preventDefault(); event.dataTransfer.dropEffect = "copy"; }}
        onDrop={(event) => {
          if (!workbench || !event.dataTransfer.files.length) return;
          event.preventDefault();
          const dropped = Array.from(event.dataTransfer.files);
          const nonImages = dropped.filter((file) => !file.type.startsWith("image/"));
          const nativePaths = nonImages.map((file) => (file as File & { path?: string }).path).filter((item): item is string => Boolean(item));
          if (documentsApi?.attachUniversal && nativePaths.length) {
            void import("../../composer/universalAttachments").then(({ attachDroppedPaths }) =>
              attachDroppedPaths(nativePaths, { locale, cwd: config.cwd, onAttached: (items) => appendUniversalAttachments(items), setToast }),
            ).then((attached) => {
              if (!attached.length) receiveComposerFiles(dropped);
              else {
                const images = dropped.filter((file) => file.type.startsWith("image/"));
                if (images.length) void addAttachments(images);
              }
            }).catch(() => receiveComposerFiles(dropped));
          } else {
            receiveComposerFiles(dropped);
          }
        }}
      >
        {workbench && queuedCount(steeringQueue) > 0 ? <Suspense fallback={null}><WorkbenchSteeringQueue queue={steeringQueue} locale={locale} busy={stopping}
          onEditItem={onEditQueuedItem} onRemoveItem={onRemoveItem} onEdit={onEditQueuedAll} /></Suspense> : null}
        {showRunStrip ? <Suspense fallback={null}><WorkbenchRunContextBar context={runContext.context} failure={runContext.failure} locale={locale}
          onOpen={() => openInspectorTab("project")} onRetry={runContext.refresh} /></Suspense> : null}
        {projectRefs.references.length ? <Suspense fallback={null}><ProjectReferenceChips references={projectRefs.references} locale={locale} onRemove={projectRefs.remove} /></Suspense> : null}
        {attachments.length || universalAttachments.length ? (
          <div className="attachment-strip">
            {attachments.map((attachment, index) => (
              <div className={`attachment-preview${attachment.kind === "pdf" ? " wb-pdf-attachment" : ""}`} key={`${attachment.name}-${index}`}>
                {attachment.kind === "image" ? <img src={attachment.previewUrl} alt={attachment.name} /> :
                  <span title={attachment.name}><FileCode2 size={16} aria-hidden="true" />
                    {attachment.name} · {locale === "zh" ? `第 ${attachment.evidence.page} 页` : `Page ${attachment.evidence.page}`}
                    {attachment.evidence.truncated ? (locale === "zh" ? " · 片段" : " · Excerpt") : ""}
                  </span>}
                <button type="button" aria-label={`${removeAttachmentText} · ${attachment.name}`} title={removeAttachmentText}
                  onClick={() => {
                    const removed = attachmentsRef.current[index];
                    replaceAttachments(attachmentsRef.current.filter((_, itemIndex) => itemIndex !== index));
                    composerRef.current?.focus({ preventScroll: true });
                    if (removed) {
                      const label = locale === "zh" ? `已移除 ${removed.name}` : `Removed ${removed.name}`;
                      undoNotice.show(label, () => {
                        const current = attachmentsRef.current;
                        if (current.length + pendingAttachmentCountRef.current >= MAX_ATTACHMENTS) return setToast(t("attachmentLimit"));
                        replaceAttachments([...current.slice(0, index), removed, ...current.slice(index)]);
                      });
                    }
                  }}><X size={12} aria-hidden="true" /></button>
              </div>
            ))}
            {universalAttachments.map((item) => (
              <div className="attachment-preview wb-pdf-attachment" key={item.id}>
                <span title={item.path}><FileCode2 size={16} aria-hidden="true" />{item.name} · ~{item.estimatedTokens} tok</span>
                <button type="button" aria-label={`${removeAttachmentText} · ${item.name}`} title={removeAttachmentText}
                  onClick={() => replaceUniversalAttachments(universalAttachmentsRef.current.filter((entry) => entry.id !== item.id))}>
                  <X size={12} aria-hidden="true" />
                </button>
              </div>
            ))}
          </div>
        ) : null}
        {pendingQuotes.length ? <Suspense fallback={null}><WorkbenchQuoteChips quotes={pendingQuotes} locale={locale} disabled={switching || routeRestoring} onRemove={removeTranscriptQuote} /></Suspense> : null}
        <textarea ref={composerRef} aria-label={workbench ? wb.focusComposer : t("ask")}
          {...(slash.open ? slash.aria : workspaceIndex ? mentions.aria : {})}
          value={input}
          onChange={(event) => workspaceIndex ? mentions.input(event.currentTarget) : setInput(event.currentTarget.value)}
          onSelect={workspaceIndex ? (event) => mentions.select(event.currentTarget) : undefined}
          onFocus={(event) => { slash.focus(); if (workspaceIndex) mentions.focus(event.currentTarget); }}
          onBlur={() => { composerComposingRef.current = false; slash.blur(); if (workspaceIndex) mentions.blur(); }}
          onCompositionStart={() => { composerComposingRef.current = true; slash.compositionStart(); composerSuggestion.onCompositionStart(); if (workspaceIndex) mentions.compositionStart(); }}
          onCompositionEnd={(event) => { composerComposingRef.current = false; slash.compositionEnd(); composerSuggestion.onCompositionEnd(); if (workspaceIndex) mentions.compositionEnd(event.currentTarget); }}
          onKeyDown={onComposerKeyDown}
          onPaste={(event) => { if (!workbench) return; const files = Array.from(event.clipboardData.files); if (files.length) receiveComposerFiles(files); }}
          placeholder={withSendKeyHint(composerGhost ? undefined : pendingQuotes.length ? paneTitles[locale].quoteHint : chatSurface ? shell.chatPlaceholder
            : isStreaming ? STEER_PLACEHOLDER[locale] : shell.placeholder,
            locale, prefs["general.sendKey"], bootstrap.platform === "darwin")}
          rows={1}
        />
        {slash.open ? <Suspense fallback={null}><DeferredSlashMenu controller={slash} locale={locale} /></Suspense> : null}
        {composerGhost ? <Suspense fallback={null}><DeferredComposerSuggestion value={composerGhost} locale={locale} anchor={composerRef} /></Suspense> : null}
        {workspaceIndex ? <Suspense fallback={null}>
          <DeferredMentions controller={mentions} locale={locale} />
          <DeferredReferenceChips draft={composerDraft} scopeKey={indexScope} locale={locale} onOpen={openIndexTarget} />
        </Suspense> : null}
        <div className="composer-actions">
          <div className="composer-left">
            <input ref={fileInputRef} type="file" accept={workbench && documentsApi ? "image/*,application/pdf,.pdf" : "image/*"} multiple hidden
              onChange={(event) => {
                const files = event.currentTarget.files ? Array.from(event.currentTarget.files) : null;
                event.currentTarget.value = "";
                if (workbench && files) receiveComposerFiles(files);
                else void addAttachments(files);
              }}
            />
            <ShellMenuButton label={shell.addMenu} className="wb-composer-add" side="above" items={() => [
              { id: "attach", label: workbench && documentsApi ? shell.attach : t("attach"), icon: <Paperclip size={14} />, onSelect: () => fileInputRef.current?.click() },
              ...(documentsApi?.attachUniversal && documentsApi?.pickFiles ? [{ id: "attach-files", label: locale === "zh" ? "附加代码或文档…" : "Attach files…", icon: <FileCode2 size={14} />, onSelect: () => {
                void import("../../composer/universalAttachments").then(({ pickUniversalAttachments }) =>
                  pickUniversalAttachments("files", { locale, cwd: config.cwd, onAttached: (items) => appendUniversalAttachments(items), setToast }),
                );
              } }] : []),
              ...(documentsApi?.attachUniversal && documentsApi?.pickFolder ? [{ id: "attach-folder", label: locale === "zh" ? "附加文件夹…" : "Attach folder…", icon: <FileText size={14} />, onSelect: () => {
                void import("../../composer/universalAttachments").then(({ pickUniversalAttachments }) =>
                  pickUniversalAttachments("folder", { locale, cwd: config.cwd, onAttached: (items) => appendUniversalAttachments(items), setToast }),
                );
              } }] : []),
              ...(documentsApi ? [{ id: "documents", label: shell.documentPreview, icon: <FileText size={14} />, onSelect: () => openInspectorTab("documents") }] : []),
              ...(workspaceIndex ? [{ id: "reference", label: shell.reference, icon: <AtSign size={14} />, onSelect: () => insertComposerText("@") }] : []),
              ...(slashCodeSurface ? [{ id: "commands", label: shell.commands, icon: <SquareSlash size={14} />, onSelect: () => insertComposerText(input ? " /" : "/") }] : []),
              ...(composerAssistApi ? [{ id: "suggestions", label: shell.suggestions, icon: <Sparkles size={14} />, separatorBefore: true, checked: config.composerSuggestions === true,
                disabled: switching || isStreaming || isCompacting || routeRestoring || rewinding,
                onSelect: () => void restartWith({ composerSuggestions: config.composerSuggestions !== true }) }] : []),
            ]}>
              <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
            </ShellMenuButton>
            {permissionStatus && window.beichen.setWorkbenchPermissionMode && prefs["interface.composer.permission"] ? (
              <Suspense fallback={null}><DeferredPermissions status={permissionStatus} locale={locale} busy={switching || Boolean(planDialog)}
                onMode={(mode) => void changePermissionMode(mode)} loadRules={window.beichen.getWorkbenchEffectiveRules} /></Suspense>
            ) : null}
          </div>
          <div className="composer-right">
            {prefs["interface.composer.model"] ? <ModelReasoningControl
              models={engineModels} activeModel={activeModel} configuredModelId={config.modelId}
              thinkingOptions={thinkingOptions} thinkingLevel={thinkingLevel} locale={locale}
              busy={switching || isStreaming || routeRestoring}
              onModel={onModel} onThinking={onThinking}
              initialOpen={Boolean(bootstrap.modelControlOverride)} initialSubmenu={bootstrap.modelControlSubmenuOverride}
              onConnect={() => openSettingsTab("models")}
            /> : null}
            {prefs["interface.composer.tokenRate"] ? <span className="wb-composer-rate token-rate">{tokenRate.toFixed(1)} tok/s</span> : null}
            {prefs["interface.composer.context"] ? <ContextRing locale={locale} shell={shell} percent={contextPercent}
              percentText={contextPercent == null ? undefined : formatContextShare(contextPercent, locale)}
              used={contextTokens} limit={contextWindow} rate={tokenRate} meter={contextMeter} pinRequest={usagePin} alwaysShow={isCompacting}
              onOpenDetails={fullCode ? () => openInspectorTab("details") : undefined}
              details={<Suspense fallback={<p className="wb-empty" role="status">{t("tokenDashboard")}…</p>}>
                <DeferredTokenDrawer stats={sessionStats} contextReport={contextReport} latestUsage={latestUsage} model={activeModel} locale={locale}
                  tokenRate={tokenRate} runTokens={runTokens} runElapsed={runElapsed} rateHistory={rateHistory} usageSource={usageSource}
                  thinkingLevel={thinkingLevel} isStreaming={isStreaming} isCompacting={isCompacting}
                  autoCompactionEnabled={autoCompactionEnabled} open t={t} />
              </Suspense>} /> : <span className="wb-visually-hidden" data-context-meter="composer">{contextMeter}</span>}
            {isStreaming ? (
              <div className="wb-composer-run-controls">
                {workbench && (input.trim() || attachments.length || universalAttachments.length) ? (
                  <button type="button" className="send-button wb-steer" aria-label={wb.steer} title={wb.steer}
                    disabled={stopping || pendingAttachmentCount > 0 || switching || routeRestoring} onClick={() => void sendPrompt()}>
                    <CornerDownLeft size={16} />
                  </button>
                ) : null}
                <button className="send-button stop" aria-label={t("stop")} title={`${t("stop")} (Esc)`} aria-keyshortcuts="Escape"
                  disabled={stopping} onClick={() => void stopRun()}>
                  <Square size={12} fill="currentColor" aria-hidden="true" />
                </button>
              </div>
            ) : (
              <button className="send-button" aria-label={sendText}
                title={!modelReady ? (locale === "zh" ? "请先连接模型" : "Connect a model first")
                  : !input.trim() && !attachments.length && !universalAttachments.length ? (locale === "zh" ? "先输入内容" : "Type a message first") : sendText}
                disabled={(!input.trim() && !attachments.length && !universalAttachments.length) || pendingAttachmentCount > 0 || switching || routeRestoring}
                onClick={() => void sendPrompt()}><ArrowUp size={17} aria-hidden="true" /></button>
            )}
          </div>
        </div>
        {permissionStatus && window.beichen.setWorkbenchPermissionMode && !planDialog ? <Suspense fallback={null}><DeferredShellRestriction status={permissionStatus} locale={locale}
          busy={switching || Boolean(planDialog)} onMode={(mode) => void changePermissionMode(mode)} quietShell /></Suspense> : null}
      </div>
      {empty && modelReady && prefs["interface.welcomeSuggestions"] ? <div className="suggestion-grid">
        {suggestions.map((suggestion) => (
          <button key={suggestion} type="button" onClick={() => { setInput(suggestion); focusComposer(); }}>
            {workbench ? <FileCode2 size={16} strokeWidth={1.75} aria-hidden="true" /> : <MessageSquare size={16} strokeWidth={1.75} aria-hidden="true" />}
            <span>{suggestion}</span>
          </button>
        ))}
      </div> : null}
    </div>
  );
}
