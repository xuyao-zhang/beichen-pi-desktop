import { useEffect, type Dispatch, type RefObject, type SetStateAction } from "react";
import type { LiveMessageStore } from "../../streaming/liveMessageStore";
import { textFromContent } from "../../messageUtils";
import { parseSettledApproval } from "../../permissionParse";
import { EMPTY_STEERING_QUEUE, steeringQueueFromEvent } from "./steeringHelpers";
import type { SteeringQueue } from "../../sessionControlsTypes";
import { accumulateReportedTokens, isTerminalBackendStatus } from "../../uiUtils";
import type { WorkbenchPane, WorkbenchView } from "../../workbenchState";

type TurnTelemetryModule = typeof import("../../sessionDetails/turnTelemetryStore");
let telemetryModule: TurnTelemetryModule | null = null;
let telemetryPromise: Promise<TurnTelemetryModule> | null = null;
function withTelemetry(fn: (mod: TurnTelemetryModule) => void) {
  if (telemetryModule) { fn(telemetryModule); return; }
  if (!telemetryPromise) {
    telemetryPromise = import("../../sessionDetails/turnTelemetryStore").then((mod) => {
      telemetryModule = mod;
      return mod;
    });
  }
  void telemetryPromise.then(fn, () => undefined);
}
import type {
  AgentMessage,
  AuthPromptRequest,
  BootstrapData,
  ContentBlock,
  ContextReport,
  CustomApiInfo,
  ExtensionDialog,
  Locale,
  MessageUsage,
  PerformanceProfile,
  SessionInfo,
  ToolRun,
  VisualTheme,
  WindowConfig,
} from "../../types";
import { estimateTokenCount } from "./appHelpers";

export function usePiEventStream({
  localeRef,
  configRef,
  liveStore,
  toolUpdates,
  resetLiveOutput,
  runMetricsRef,
  runSettledRef,
  settleRef,
  restoreFullAfterLightRef,
  restoreRouteRef,
  loadEngineState,
  isStreaming,
  setBootstrap,
  setConfig,
  setTheme,
  setLocale,
  setSettingsTab,
  setSettingsOpen,
  setProfiles,
  setCustomApis,
  setSecurityNoticeAccepted,
  setFirstRunOpen,
  setSessions,
  setMessages,
  setToolRuns,
  setContextReport,
  setBackendStatus,
  setAuthPrompt,
  setExtensionDialog,
  setToast,
  setInput,
  setWorkbenchView,
  setMaxPane,
  setIsStreaming,
  setIsCompacting,
  setCompactionEstimate,
  setSteeringQueue,
  setTokenRate,
  setRunTokens,
  setRunElapsed,
  setRateHistory,
  setUsageSource,
  setLiveUsage,
}: {
  localeRef: RefObject<Locale>;
  configRef: RefObject<WindowConfig | null>;
  liveStore: LiveMessageStore;
  toolUpdates: { push: (id: string, value: unknown) => void; drop: (id: string) => void; cancel: () => void };
  resetLiveOutput: () => void;
  runMetricsRef: RefObject<{ startedAt: number; estimatedTokens: number; actualTokens: number }>;
  runSettledRef: RefObject<boolean>;
  settleRef: RefObject<() => void>;
  restoreFullAfterLightRef: RefObject<boolean>;
  restoreRouteRef: RefObject<() => Promise<boolean>>;
  loadEngineState: () => Promise<void>;
  isStreaming: boolean;
  setBootstrap: Dispatch<SetStateAction<BootstrapData | null>>;
  setConfig: Dispatch<SetStateAction<WindowConfig | null>>;
  setTheme: (next: VisualTheme | ((current: VisualTheme) => VisualTheme)) => void;
  setLocale: (next: Locale) => void;
  setSettingsTab: Dispatch<SetStateAction<string>>;
  setSettingsOpen: Dispatch<SetStateAction<boolean>>;
  setProfiles: Dispatch<SetStateAction<PerformanceProfile[]>>;
  setCustomApis: Dispatch<SetStateAction<CustomApiInfo[]>>;
  setSecurityNoticeAccepted: Dispatch<SetStateAction<boolean>>;
  setFirstRunOpen: Dispatch<SetStateAction<boolean>>;
  setSessions: Dispatch<SetStateAction<SessionInfo[]>>;
  setMessages: Dispatch<SetStateAction<AgentMessage[]>>;
  setToolRuns: Dispatch<SetStateAction<ToolRun[]>>;
  setContextReport: Dispatch<SetStateAction<ContextReport | null>>;
  setBackendStatus: Dispatch<SetStateAction<{ state: string; message?: string }>>;
  setAuthPrompt: Dispatch<SetStateAction<AuthPromptRequest | null>>;
  setExtensionDialog: Dispatch<SetStateAction<ExtensionDialog | null>>;
  setToast: Dispatch<SetStateAction<string | null>>;
  setInput: (next: string | ((input: string) => string)) => void;
  setWorkbenchView: Dispatch<SetStateAction<WorkbenchView>>;
  setMaxPane: Dispatch<SetStateAction<WorkbenchPane | null>>;
  setIsStreaming: Dispatch<SetStateAction<boolean>>;
  setIsCompacting: Dispatch<SetStateAction<boolean>>;
  setCompactionEstimate: Dispatch<SetStateAction<number | null>>;
  setSteeringQueue: Dispatch<SetStateAction<SteeringQueue>>;
  setTokenRate: Dispatch<SetStateAction<number>>;
  setRunTokens: Dispatch<SetStateAction<number>>;
  setRunElapsed: Dispatch<SetStateAction<number>>;
  setRateHistory: Dispatch<SetStateAction<number[]>>;
  setUsageSource: Dispatch<SetStateAction<"reported" | "estimated">>;
  setLiveUsage: Dispatch<SetStateAction<MessageUsage | undefined>>;
}) {
  useEffect(() => {
    const settleRunMetrics = () => {
      if (runMetricsRef.current.startedAt > 0) {
        const elapsed = Math.max(0.25, (performance.now() - runMetricsRef.current.startedAt) / 1000);
        const count = runMetricsRef.current.actualTokens || runMetricsRef.current.estimatedTokens;
        const rate = count / elapsed;
        setTokenRate(rate);
        setRunTokens(count);
        setRunElapsed(elapsed);
        setRateHistory((history) => [...history.slice(-39), rate]);
      }
      setIsStreaming(false);
      setSteeringQueue(EMPTY_STEERING_QUEUE);
      liveStore.clear();
      toolUpdates.cancel();
    };
    const isErrorAssistant = (message: any) =>
      message?.role === "assistant" && (message.stopReason === "error" || Boolean(message.errorMessage));

    const offPi = window.beichen.onPiEvent((payload) => {
      const event = payload as any;
      switch (event.type) {
        case "agent_start": {
          runSettledRef.current = false;
          const startedAt = performance.now();
          runMetricsRef.current = { startedAt, estimatedTokens: 0, actualTokens: 0 };
          withTelemetry((mod) => mod.recordTurnStart({ at: startedAt }));
          setTokenRate(0);
          setRunTokens(0);
          setRunElapsed(0);
          setRateHistory([0]);
          setUsageSource("estimated");
          setIsStreaming(true);
          resetLiveOutput();
          break;
        }
        case "message_start":
          if (event.message?.role === "assistant") {
            liveStore.start({
              ...event.message,
              content: Array.isArray(event.message.content)
                ? event.message.content.map((block: ContentBlock) => ({ ...block }))
                : event.message.content || [],
            });
          } else if (event.message?.role === "user" && configRef.current?.surface === "codex") {
            setMessages((current) => {
              const localIndex = current.reduce((last, message, index) => message.local &&
                textFromContent(message.content) === textFromContent(event.message.content) ? index : last, -1);
              return localIndex === -1 ? [...current, event.message] :
                current.map((message, index) => index === localIndex ? event.message : message);
            });
          }
          break;
        case "message_update":
          liveStore.push(event.assistantMessageEvent, event.usage);
          if (
            typeof event.assistantMessageEvent?.delta === "string" &&
            (event.assistantMessageEvent.type === "text_delta" || event.assistantMessageEvent.type === "thinking_delta")
          ) {
            const firstTokenAt = performance.now();
            withTelemetry((mod) => mod.recordFirstToken(firstTokenAt));
            runMetricsRef.current.estimatedTokens += estimateTokenCount(event.assistantMessageEvent.delta);
          }
          break;
        case "message_end":
          if (event.message?.role === "assistant") {
            setMessages((current) => {
              const responseId = event.message.responseId;
              if (responseId && current.some((message) => message.responseId === responseId)) return current;
              return [...current, event.message];
            });
            liveStore.clear();
            if (isErrorAssistant(event.message)) {
              const out = event.message?.usage?.output ?? runMetricsRef.current.actualTokens;
              const usage = event.message?.usage;
              const settledAt = performance.now();
              withTelemetry((mod) => mod.recordTurnSettled({ at: settledAt, outputTokens: out, usage, error: true }));
              settleRunMetrics();
            } else if (event.message?.usage) {
              const out = event.message.usage.output ?? runMetricsRef.current.actualTokens;
              const usage = event.message.usage;
              const settledAt = performance.now();
              withTelemetry((mod) => mod.recordTurnSettled({ at: settledAt, outputTokens: out, usage }));
            }
          }
          if (typeof event.message?.usage?.output === "number") {
            runMetricsRef.current.actualTokens = accumulateReportedTokens(
              runMetricsRef.current.actualTokens,
              event.message.usage.output,
            );
            setUsageSource("reported");
          }
          break;
        case "turn_end":
          if (isErrorAssistant(event.message)) settleRunMetrics();
          break;
        case "tool_execution_start":
          setToolRuns((runs) => [
            ...runs.filter((run) => run.id !== event.toolCallId),
            { id: event.toolCallId, name: event.toolName, args: event.args, status: "running", startedAt: Date.now() },
          ]);
          break;
        case "tool_execution_update":
          toolUpdates.push(event.toolCallId, event.partialResult);
          break;
        case "tool_execution_end":
          toolUpdates.drop(event.toolCallId);
          setToolRuns((runs) =>
            runs.map((run) =>
              run.id === event.toolCallId
                ? { ...run, result: event.result, status: event.isError ? "error" : "done", endedAt: Date.now() }
                : run,
            ),
          );
          if (!event.isError && event.toolName === "publish_artifact") {
            window.dispatchEvent(new CustomEvent("beichen:open-inspector-tab", { detail: { tab: "artifacts", auto: true } }));
          }
          break;
        case "agent_end": {
          const lastAssistant = Array.isArray(event.messages)
            ? [...event.messages].reverse().find((message: any) => message?.role === "assistant")
            : undefined;
          if (lastAssistant?.model && configRef.current && (configRef.current.modelId !== lastAssistant.model || (lastAssistant.provider && configRef.current.provider !== lastAssistant.provider))) {
            const merged = {
              ...configRef.current,
              ...(lastAssistant.provider ? { provider: lastAssistant.provider } : {}),
              modelId: lastAssistant.model,
            };
            configRef.current = merged;
            setConfig(merged);
          }
          if (isErrorAssistant(lastAssistant)) {
            setMessages((current) => {
              const responseId = lastAssistant.responseId;
              if (responseId && current.some((message) => message.responseId === responseId)) return current;
              const tail = current[current.length - 1];
              if (tail?.role === "assistant" && tail.stopReason === lastAssistant.stopReason && tail.errorMessage === lastAssistant.errorMessage) return current;
              return [...current, lastAssistant];
            });
            settleRunMetrics();
            if (!runSettledRef.current) {
              runSettledRef.current = true;
              settleRef.current();
            }
          }
          break;
        }
        case "auto_retry_end":
          if (event.success === false) {
            settleRunMetrics();
            if (!runSettledRef.current) {
              runSettledRef.current = true;
              settleRef.current();
            }
          }
          break;
        case "agent_settled": {
          const out = runMetricsRef.current.actualTokens || runMetricsRef.current.estimatedTokens;
          const settledAt = performance.now();
          withTelemetry((mod) => mod.recordTurnSettled({ at: settledAt, outputTokens: out }));
          settleRunMetrics();
          if (!runSettledRef.current) {
            runSettledRef.current = true;
            settleRef.current();
          }
          break;
        }
        case "queue_update":
          setSteeringQueue(steeringQueueFromEvent(event));
          break;
        case "compaction_start":
          setIsCompacting(true);
          break;
        case "compaction_end":
          setIsCompacting(false);
          if (typeof event.result?.estimatedTokensAfter === "number") setCompactionEstimate(event.result.estimatedTokensAfter);
          break;
        case "extension_error":
          setToast(event.error || `扩展错误：${event.extensionPath || "unknown"}`);
          break;
        case "extension_ui_request":
          if (event.method === "notify") setToast(event.message || "插件通知");
          else if (event.method === "setStatus" && event.statusKey === "beichen.approval") {
            const settled = parseSettledApproval(event.statusText);
            if (settled) {
              setExtensionDialog((current) => current?.method === "confirm" && current.message?.includes(`审批 · Approval: ${settled.approvalId}`) ? null : current);
              void import("../../permissionCopy").then(({ permissionCopy }) => {
                const copy = permissionCopy[localeRef.current];
                setToast(copy.settled[settled.decision](copy[settled.mode] ?? settled.mode));
              });
            }
          } else if (event.method === "set_editor_text") setInput(event.text || "");
          else if (event.method === "setTitle" && event.title) document.title = event.title;
          else if (["select", "confirm", "input", "editor"].includes(event.method)) {
            setExtensionDialog(event);
            if (event.method === "confirm" && configRef.current?.surface === "codex" && window.beichen.getWorkbenchPermissions) {
              setWorkbenchView("code");
              setMaxPane(null);
            }
          }
          break;
        default:
          break;
      }
    });

    const offContextReport = window.beichen.onContextReport(setContextReport);
    let bootCompleted = false;
    let sawRestarting = false;
    const offStatus = window.beichen.onBackendStatus((status) => {
      setBackendStatus(status);
      if (status.state === "starting" && bootCompleted) {
        sawRestarting = true;
        return;
      }
      if (status.state === "ready" && bootCompleted && sawRestarting) {
        sawRestarting = false;
        void loadEngineState().catch(() => undefined);
        return;
      }
      if (!isTerminalBackendStatus(status.state)) return;

      setIsStreaming(false);
      setIsCompacting(false);
      setSteeringQueue(EMPTY_STEERING_QUEUE);
      liveStore.clear();
      toolUpdates.cancel();
      setExtensionDialog(null);
      setToolRuns((runs) => runs.map((run) => run.status === "running"
        ? { ...run, status: "error", result: status.message || "Pi 引擎意外停止" }
        : run));
      if (configRef.current?.routeTier !== "full") restoreFullAfterLightRef.current = true;
      if (restoreFullAfterLightRef.current) void restoreRouteRef.current();
    });
    const offAuthPrompt = window.beichen.onAuthPrompt((request) => setAuthPrompt(request));
    const offAuthEvent = window.beichen.onAuthEvent((payload) => {
      const event = (payload as any).event;
      if (event?.type === "progress" || event?.type === "info") setToast(event.message);
      if (event?.type === "device_code") setToast(`设备代码：${event.userCode}`);
    });

    void (async () => {
      try {
        const data = await window.beichen.bootstrap();
        if (data.visualThemeOverride) setTheme(data.visualThemeOverride);
        if (data.localeOverride) setLocale(data.localeOverride);
        if (data.rendererRecovered) setToast((data.localeOverride ?? window.localStorage.getItem("beichen-locale-v1.1")) === "en"
          ? "The window stopped unexpectedly and was reloaded. The session kept running." : "窗口意外退出后已重新加载，会话一直在运行。");
        if (data.settingsTabOverride) {
          setSettingsTab(data.settingsTabOverride);
          setSettingsOpen(true);
        }
        setBootstrap(data);
        setConfig(data.config);
        configRef.current = data.config;
        setProfiles(data.profiles);
        setCustomApis(data.customApis || []);
        setSecurityNoticeAccepted(data.securityNoticeAccepted);
        if (data.firstRunPending) setFirstRunOpen(true);
        await loadEngineState();
        bootCompleted = true;
        setSessions(await window.beichen.listSessions());
      } catch (error) {
        setToast(error instanceof Error ? error.message : "北辰 Pi 启动失败");
      }
    })();

    return () => {
      offPi();
      offContextReport();
      offStatus();
      offAuthPrompt();
      offAuthEvent();
    };
  }, [loadEngineState]);

  useEffect(() => {
    if (!isStreaming) return;
    const timer = window.setInterval(() => {
      const elapsed = Math.max(0.25, (performance.now() - runMetricsRef.current.startedAt) / 1000);
      const count = runMetricsRef.current.actualTokens || runMetricsRef.current.estimatedTokens;
      const rate = count / elapsed;
      setTokenRate(rate);
      setRunTokens(count);
      setRunElapsed(elapsed);
      setRateHistory((history) => [...history.slice(-39), rate]);
      setLiveUsage(liveStore.getShape() ? liveStore.getSnapshot()?.usage : undefined);
    }, 400);
    return () => window.clearInterval(timer);
  }, [isStreaming, liveStore]);
}
