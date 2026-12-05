import type { Dispatch, RefObject, SetStateAction } from "react";
import type { LiveMessageStore } from "../../streaming/liveMessageStore";
import { planQueueEdit, requeueCommand } from "../../composer/steeringQueueEdit.ts";
import { composerCopy } from "../../composer/composerCopy.ts";
import { describeRunError, EMPTY_STEERING_QUEUE, formatTokens, mergeQueuedIntoDraft, queuedCount, steeringQueueFromEvent } from "../../sessionControlsState";
import { sessionControlsCopy } from "../../sessionControlsCopy";
import type { HistorySearchHit, HistorySearchSession, SteeringQueue } from "../../sessionControlsTypes";
import type { PlanDecision } from "../../WorkbenchPlanApproval";
import type { LifecycleCreateResult, SnapshotSelection } from "../../workspaceLifecycleTypes";
import type { WorkbenchPermissionMode, WorkbenchPermissionStatus } from "../../permissionTypes";
import type { WorkbenchPane, WorkbenchView } from "../../workbenchState";
import type { Attachment, ExtensionDialog, Locale, SessionInfo, SessionStats, WindowConfig, WorkbenchSession, WorkbenchSessionTree } from "../../types";
import { MAX_ATTACHMENTS } from "./appHelpers";

export interface SessionLifecycleContext {
  locale: Locale;
  attachmentLimitText: string;
  attachmentReadErrorText: string;
  noForkPointText: string;
  configRef: RefObject<WindowConfig | null>;
  setConfig: Dispatch<SetStateAction<WindowConfig | null>>;
  switching: boolean;
  setSwitching: Dispatch<SetStateAction<boolean>>;
  isStreaming: boolean;
  setIsStreaming: Dispatch<SetStateAction<boolean>>;
  isCompacting: boolean;
  routeRestoring: boolean;
  busy: boolean;
  canCreateManaged: boolean;
  documentsApi?: typeof window.beichen.documents;
  indexScope: string;
  permissionStatus: WorkbenchPermissionStatus | null;
  planDialog: ExtensionDialog | null;
  extensionDialog: ExtensionDialog | null;
  setExtensionDialog: Dispatch<SetStateAction<ExtensionDialog | null>>;
  workbenchTree: WorkbenchSessionTree | null;
  sessionStats: SessionStats | null;
  navigationSessions: WorkbenchSession[];
  steeringQueue: SteeringQueue;
  setSteeringQueue: Dispatch<SetStateAction<SteeringQueue>>;
  streamingNow: RefObject<boolean>;
  composerRef: RefObject<HTMLTextAreaElement | null>;
  liveStore: LiveMessageStore;
  loadEngineState: () => Promise<void>;
  readWorkbenchTree: () => Promise<WorkbenchSessionTree | null>;
  setSessions: Dispatch<SetStateAction<SessionInfo[]>>;
  setWorkbenchView: Dispatch<SetStateAction<WorkbenchView>>;
  setMaxPane: Dispatch<SetStateAction<WorkbenchPane | null>>;
  setWorkbenchRevision: Dispatch<SetStateAction<number>>;
  setWorkbenchFork: Dispatch<SetStateAction<{ entryId: string; clearInput: boolean | string } | null>>;
  setHistoryJump: Dispatch<SetStateAction<{ sessionId: string; entryId: string } | null>>;
  setCompactionEstimate: Dispatch<SetStateAction<number | null>>;
  setDocumentTarget: Dispatch<SetStateAction<{ scope: string; source?: { path: string }; attachment?: { file: File } } | undefined>>;
  openInspectorTab: (tab: "documents") => void;
  setInput: (next: string | ((input: string) => string)) => void;
  setTokenRate: Dispatch<SetStateAction<number>>;
  setRunTokens: Dispatch<SetStateAction<number>>;
  setRunElapsed: Dispatch<SetStateAction<number>>;
  setRateHistory: Dispatch<SetStateAction<number[]>>;
  setToast: Dispatch<SetStateAction<string | null>>;
  restoreFullAfterLightRef: RefObject<boolean>;
  attachmentsRef: RefObject<Attachment[]>;
  pendingAttachmentCountRef: RefObject<number>;
  setPendingAttachmentCount: Dispatch<SetStateAction<number>>;
  replaceAttachments: (next: Attachment[]) => void;
  undoNotice: { show: (message: string, undo: () => void | Promise<void>) => number };
  restartWith: (patch: Partial<WindowConfig>, options?: { background?: boolean }) => Promise<boolean>;
  abortCommand: () => Promise<unknown>;
  newSessionCommand: () => Promise<any>;
  clearQueueCommand: () => Promise<unknown>;
  requeueRawCommand: (payload: Record<string, unknown>) => Promise<unknown>;
  compactCommand: (customInstructions?: string) => Promise<{ tokensBefore?: number; estimatedTokensAfter?: number } | undefined>;
}

export async function forkFromNodeAction(ctx: SessionLifecycleContext, entryId: string, useWorktree = false, snapshot?: SnapshotSelection) {
  const fork = window.beichen.forkWorkbenchSession;
  if (!fork || ctx.switching || ctx.isStreaming || ctx.isCompacting || ctx.routeRestoring) return false;
  const listed = (tree: WorkbenchSessionTree | null): tree is WorkbenchSessionTree =>
    Boolean(tree && tree.sessionId === ctx.sessionStats?.sessionId && tree.nodes.some((node) => node.id === entryId));
  const tree = listed(ctx.workbenchTree) ? ctx.workbenchTree : await ctx.readWorkbenchTree();
  if (!listed(tree)) { ctx.setToast(ctx.noForkPointText); return false; }
  ctx.setSwitching(true);
  try {
    const result = await fork({ entryId, sessionId: tree.sessionId, ...(useWorktree ? { useWorktree } : {}), ...(snapshot ? { snapshot } : {}) });
    if (result.cancelled) return false;
    if (result.session?.cwd && ctx.configRef.current) {
      const next = { ...ctx.configRef.current, cwd: result.session.cwd };
      ctx.configRef.current = next;
      ctx.setConfig(next);
    }
    ctx.setWorkbenchView("code");
    ctx.setMaxPane(null);
    await ctx.loadEngineState();
    ctx.setSessions(await window.beichen.listSessions());
    return true;
  } catch (error) {
    ctx.setToast(error instanceof Error ? error.message : String(error));
    return false;
  } finally {
    ctx.setSwitching(false);
  }
}

export async function requestWorkbenchForkAction(ctx: SessionLifecycleContext, entryId: string, clearInput: boolean | string = false) {
  const clearFork = (cmd: boolean | string) => {
    if (cmd) ctx.setInput((current) => typeof cmd === "string" && current.trim() !== cmd ? current : "");
  };
  const capabilities = await window.beichen.getWorkbenchCapabilities?.().catch(() => null);
  if (capabilities?.worktreeFork) {
    ctx.setWorkbenchFork({ entryId, clearInput });
    return;
  }
  if (typeof clearInput === "string") clearFork(clearInput);
  const forked = await forkFromNodeAction(ctx, entryId);
  if (forked && clearInput === true) clearFork(true);
  if (!forked && typeof clearInput === "string") ctx.setInput((current) => current || clearInput);
}

export async function addAttachmentsAction(ctx: SessionLifecycleContext, files: File[] | null) {
  if (!files) return;
  const imageFiles = files.filter((file) => file.type.startsWith("image/"));
  const remainingSlots = Math.max(0, MAX_ATTACHMENTS - ctx.attachmentsRef.current.length - ctx.pendingAttachmentCountRef.current);
  if (imageFiles.length > remainingSlots) ctx.setToast(ctx.attachmentLimitText);
  const selectedFiles = imageFiles.slice(0, remainingSlots);
  ctx.pendingAttachmentCountRef.current += selectedFiles.length;
  ctx.setPendingAttachmentCount(ctx.pendingAttachmentCountRef.current);
  const next: Attachment[] = [];
  let readFailed = false;
  try {
    for (const file of selectedFiles) {
      try {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(reader.error || new Error("Image read failed"));
          reader.readAsDataURL(file);
        });
        next.push({ kind: "image", name: file.name, mimeType: file.type, data: dataUrl.split(",")[1] || "", previewUrl: dataUrl });
      } catch { readFailed = true; }
    }
  } finally {
    ctx.pendingAttachmentCountRef.current = Math.max(0, ctx.pendingAttachmentCountRef.current - selectedFiles.length);
    ctx.setPendingAttachmentCount(ctx.pendingAttachmentCountRef.current);
  }
  if (readFailed) ctx.setToast(ctx.attachmentReadErrorText);
  if (next.length) ctx.replaceAttachments([...ctx.attachmentsRef.current, ...next].slice(0, MAX_ATTACHMENTS));
}

export function receiveComposerFilesAction(ctx: SessionLifecycleContext, files: File[]) {
  if (ctx.documentsApi) {
    const documents = files.filter((file) => !file.type.startsWith("image/"));
    if (documents.length === 1) {
      ctx.setDocumentTarget({ scope: ctx.indexScope, attachment: { file: documents[0] } });
      ctx.openInspectorTab("documents");
    } else if (documents.length > 1) {
      ctx.setToast(ctx.locale === "zh" ? "一次预览一个文档。" : "Preview one document at a time.");
    }
  }
  void addAttachmentsAction(ctx, files);
}

export async function newSessionAction(ctx: SessionLifecycleContext) {
  ctx.setSwitching(true);
  try {
    const mustResetBackend = Boolean((ctx.configRef.current?.routeTier && ctx.configRef.current.routeTier !== "full") || ctx.restoreFullAfterLightRef.current);
    if (ctx.isStreaming) {
      try { await ctx.abortCommand(); } catch { /* Full restart below recovers. */ }
    }
    if (mustResetBackend) {
      ctx.restoreFullAfterLightRef.current = false;
      const restored = await ctx.restartWith({ routeTier: "full" }, { background: true });
      if (!restored) return;
    }
    const leavePlan = ctx.configRef.current?.permissionMode === "plan" ? ctx.permissionStatus?.rememberedMode : undefined;
    if (leavePlan && leavePlan !== "plan" && window.beichen.setWorkbenchPermissionMode) {
      const next = await window.beichen.setWorkbenchPermissionMode(leavePlan);
      ctx.configRef.current = next;
      ctx.setConfig(next);
    }
    const result = await ctx.newSessionCommand();
    if (!result?.cancelled) {
      ctx.setWorkbenchView("code");
      ctx.setMaxPane(null);
      await ctx.loadEngineState();
      ctx.liveStore.clear();
      ctx.setIsStreaming(false);
      ctx.setTokenRate(0);
      ctx.setRunTokens(0);
      ctx.setRunElapsed(0);
      ctx.setRateHistory([0]);
      ctx.setSessions(await window.beichen.listSessions());
      ctx.setWorkbenchRevision((value) => value + 1);
    }
  } catch (error) {
    ctx.setToast(error instanceof Error ? error.message : ctx.locale === "zh" ? "新建会话失败" : "Could not start a new session");
  } finally {
    ctx.setSwitching(false);
  }
}

export async function selectSessionAction(ctx: SessionLifecycleContext, session: SessionInfo) {
  if (ctx.switching) return;
  if (!session.path && session.id === ctx.sessionStats?.sessionId) return;
  try {
    ctx.setSwitching(true);
    const switchWorkbenchSession = ctx.configRef.current?.surface === "codex" ? window.beichen.switchWorkbenchSession : undefined;
    const result = switchWorkbenchSession
      ? await switchWorkbenchSession(session.id)
      : await window.beichen.switchSession(session.path);
    if (result?.cancelled) return;
    if (ctx.configRef.current && "cwd" in result && typeof result.cwd === "string") {
      const next = { ...ctx.configRef.current, cwd: result.cwd };
      ctx.configRef.current = next;
      ctx.setConfig(next);
    }
    ctx.setWorkbenchView("code");
    ctx.setMaxPane(null);
    await ctx.loadEngineState();
  } catch (error) {
    ctx.setToast(error instanceof Error ? error.message : "会话切换失败");
  } finally {
    ctx.setSwitching(false);
  }
}

export function openHistoryHitAction(ctx: SessionLifecycleContext, target: HistorySearchSession, hit: HistorySearchHit) {
  if (!hit.active) ctx.setToast(sessionControlsCopy(ctx.locale).historyOtherBranchHint);
  ctx.setHistoryJump(hit.active ? { sessionId: target.sessionId, entryId: hit.entryId } : null);
  ctx.setWorkbenchView("code");
  ctx.setMaxPane(null);
  if (target.sessionId === ctx.sessionStats?.sessionId) return;
  const listed = ctx.navigationSessions.find((item) => item.id === target.sessionId);
  void selectSessionAction(ctx, listed ?? { id: target.sessionId, path: "", title: target.title, cwd: target.cwd, updatedAt: target.updatedAt });
}

export async function restoreHistorySessionAction(ctx: SessionLifecycleContext, target: HistorySearchSession) {
  const update = window.beichen.updateWorkbenchSession;
  if (!update) return;
  try {
    await update(target.sessionId, { archived: false });
    ctx.setWorkbenchRevision((value) => value + 1);
    ctx.setToast(sessionControlsCopy(ctx.locale).historyRestored);
  } catch (error) {
    ctx.setToast(error instanceof Error ? error.message : String(error));
  }
}

export function copyMessageTextAction(ctx: SessionLifecycleContext, value: string) {
  const copy = sessionControlsCopy(ctx.locale);
  void navigator.clipboard.writeText(value).then(
    () => ctx.setToast(copy.copied),
    () => ctx.setToast(copy.copyFailed),
  );
}

export async function editQueuedMessagesAction(ctx: SessionLifecycleContext) {
  const controls = sessionControlsCopy(ctx.locale);
  try {
    const drafts = steeringQueueFromEvent(await ctx.clearQueueCommand());
    ctx.setSteeringQueue(EMPTY_STEERING_QUEUE);
    if (queuedCount(drafts)) ctx.setInput((current) => mergeQueuedIntoDraft(drafts, current));
    ctx.setToast(controls.queueEditDone);
    window.requestAnimationFrame(() => ctx.composerRef.current?.focus());
  } catch {
    ctx.setToast(controls.queueEditFailed);
  }
}

export async function takeQueuedMessageAction(ctx: SessionLifecycleContext, index: number, mode: "edit" | "remove") {
  const composerText = composerCopy(ctx.locale);
  try {
    const plan = planQueueEdit(ctx.steeringQueue, index, steeringQueueFromEvent(await ctx.clearQueueCommand()));
    const kept: typeof plan.requeue = [];
    const returned: string[] = [];
    for (const message of plan.requeue) {
      try { await ctx.requeueRawCommand(requeueCommand(message)); kept.push(message); }
      catch { returned.push(message.text); }
    }
    ctx.setSteeringQueue({
      steering: kept.filter((item) => item.kind === "steer").map((item) => item.text),
      followUp: kept.filter((item) => item.kind === "followUp").map((item) => item.text),
    });
    if (returned.length) {
      ctx.setInput((current) => [...returned, current].filter((part) => part.trim()).join("\n\n"));
      ctx.setToast(composerText.requeueFailed);
    }
    const taken = plan.taken;
    if (!taken) { ctx.setToast(composerText.queueMoved); return; }
    if (mode === "edit") {
      ctx.setInput((current) => [taken.text, current].filter((part) => part.trim()).join("\n\n"));
      ctx.setToast(composerText.queuedTaken);
      window.requestAnimationFrame(() => ctx.composerRef.current?.focus());
      return;
    }
    ctx.undoNotice.show(composerText.queuedRemoved, async () => {
      if (ctx.streamingNow.current) {
        await ctx.requeueRawCommand(requeueCommand(taken)).catch(() => ctx.setInput((current) => [taken.text, current].filter((part) => part.trim()).join("\n\n")));
      } else {
        ctx.setInput((current) => [taken.text, current].filter((part) => part.trim()).join("\n\n"));
        ctx.setToast(composerText.queueRestoredToComposer);
      }
    });
  } catch {
    ctx.setToast(sessionControlsCopy(ctx.locale).queueEditFailed);
  }
}

export async function openMissionTaskAction(ctx: SessionLifecycleContext, taskId: string) {
  const open = window.beichen.openWorkbenchTask;
  if (!open) return;
  await open(taskId);
  const current = await window.beichen.bootstrap();
  ctx.configRef.current = current.config;
  ctx.setConfig(current.config);
  ctx.setWorkbenchView("code");
  ctx.setMaxPane(null);
  await ctx.loadEngineState();
}

export async function refreshAfterRewindAction(ctx: SessionLifecycleContext, session?: WorkbenchSession) {
  if (session?.cwd && ctx.configRef.current) {
    const next = { ...ctx.configRef.current, cwd: session.cwd };
    ctx.configRef.current = next;
    ctx.setConfig(next);
  }
  await ctx.loadEngineState();
  ctx.setSessions(await window.beichen.listSessions());
}

export async function changePermissionModeAction(ctx: SessionLifecycleContext, mode: WorkbenchPermissionMode) {
  const change = window.beichen.setWorkbenchPermissionMode;
  if (!change || ctx.switching || ctx.planDialog || mode === ctx.permissionStatus?.mode) return;
  try {
    const next = await change(mode);
    ctx.configRef.current = next;
    ctx.setConfig(next);
    await ctx.loadEngineState();
  } catch (error) {
    ctx.setToast((await import("../../permissionCopy")).describePermissionError(error, ctx.locale));
  }
}

export async function decidePlanAction(ctx: SessionLifecycleContext, decision: PlanDecision, feedback: string) {
  const dialogId = ctx.planDialog?.id;
  const decide = window.beichen.decideWorkbenchPlan;
  if (!dialogId || !decide) return;
  const next = await decide({ id: dialogId, decision, ...(feedback.trim() ? { feedback } : {}) });
  ctx.configRef.current = next;
  ctx.setConfig(next);
  ctx.setExtensionDialog((current) => current?.id === dialogId ? null : current);
  await ctx.loadEngineState();
}

export async function completeManagedSessionAction(ctx: SessionLifecycleContext, result: LifecycleCreateResult) {
  if ("session" in result && !result.cancelled && !result.openedInNewWindow) {
    ctx.setWorkbenchView("code");
    ctx.setMaxPane(null);
    await refreshAfterRewindAction(ctx, result.session);
  }
}

export async function newManagedSessionAction(ctx: SessionLifecycleContext, snapshot?: SnapshotSelection) {
  const create = window.beichen.createManagedWorkbenchSession;
  if (!create || !ctx.canCreateManaged || ctx.busy) return false;
  ctx.setSwitching(true);
  try {
    const result = await create(snapshot ? { snapshot } : undefined);
    await completeManagedSessionAction(ctx, result);
    return !result.cancelled;
  } catch (error) {
    ctx.setToast(error instanceof Error ? error.message : String(error));
    return false;
  } finally {
    ctx.setSwitching(false);
  }
}

export async function compactSessionAction(ctx: SessionLifecycleContext, customInstructions?: string) {
  try {
    const result = await ctx.compactCommand(customInstructions);
    await ctx.loadEngineState();
    if (typeof result?.estimatedTokensAfter === "number") ctx.setCompactionEstimate(result.estimatedTokensAfter);
    const before = formatTokens(result?.tokensBefore, ctx.locale);
    const after = formatTokens(result?.estimatedTokensAfter, ctx.locale);
    const controls = sessionControlsCopy(ctx.locale);
    ctx.setToast(before && after ? controls.compactDone(before, after) : controls.compactDoneUnknown);
    return true;
  } catch (error) {
    ctx.setToast(describeRunError(error, ctx.locale));
    return false;
  }
}
