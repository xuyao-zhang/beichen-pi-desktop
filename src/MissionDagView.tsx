import { useCallback, useEffect, useId, useMemo, useState, type FormEvent } from "react";
import {
  Activity,
  Ban,
  Check,
  Clock,
  Coins,
  Cpu,
  FileDiff,
  GitBranch,
  ListTree,
  RefreshCw,
  Send,
  Timer,
  TriangleAlert,
} from "lucide-react";
import { missionText } from "./missionCopy";
import { computeMissionDagLayout, formatMissionTokens } from "./missionState";
import { missionDuration, missionTone } from "./missionRowText";
import { MissionAnswerButton } from "./MissionDeck";
import { MissionLiveOutput } from "./MissionLiveOutput";
import { MissionTaskResultView } from "./MissionTaskResult";
import type { WorkbenchMission } from "./missionTypes";
import type { Locale } from "./types";

export { computeMissionDagLayout };

type DagViewMode = "dag" | "trace";
type InspectorTab = "live" | "diff" | "result";

const LIVE_STATES = new Set(["starting", "running", "awaiting_input", "cancelling"]);

function formatUsd(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return "$0.00";
  if (amount < 0.01) return `$${amount.toFixed(4)}`;
  return `$${amount.toFixed(2)}`;
}

function formatLatencyMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "—";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

function errorMessage(error: unknown, fallback: string) {
  if (error instanceof Error && error.message) {
    return error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "");
  }
  return fallback;
}

function DagStateIcon({ state }: { state: string }) {
  const tone = missionTone(state);
  return (
    <span className="wb-mission-glyph" data-tone={tone} aria-hidden="true">
      {tone === "done" ? <Check size={13} strokeWidth={2} />
        : tone === "fail" ? <TriangleAlert size={13} strokeWidth={1.75} />
        : tone === "running" || tone === "wait" ? <i />
        : state === "cancelled" ? <Ban size={13} strokeWidth={1.75} />
        : <Clock size={13} strokeWidth={1.75} />}
    </span>
  );
}

/**
 * Embedded Worktree Diff viewer for any Mission task, backed by hardened-git.cjs
 * via `workbench:mission-task-diff`.
 */
export function MissionTaskDiffViewer({ taskId, locale }: { taskId: string; locale: Locale }) {
  const text = missionText(locale);
  const [files, setFiles] = useState<MissionTaskDiffFile[] | null>(null);
  const [selectedPath, setSelectedPath] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const loadDiff = useCallback(async () => {
    const api = window.beichen.missionControl?.taskDiff;
    if (!api) {
      setFiles([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError("");
    try {
      const result = await api(taskId);
      const list = Array.isArray(result?.files) ? result.files : [];
      setFiles(list);
      setSelectedPath((current) => (current && list.some((file) => file.path === current) ? current : list[0]?.path ?? ""));
    } catch (failure) {
      setError(errorMessage(failure, text.diffFailed));
      setFiles([]);
    } finally {
      setLoading(false);
    }
  }, [taskId, text.diffFailed]);

  useEffect(() => {
    void loadDiff();
  }, [loadDiff]);

  const activeFile = files?.find((item) => item.path === selectedPath) ?? files?.[0] ?? null;

  return (
    <div className="wb-diff-viewer" data-mission-task-diff={taskId}>
      <div className="wb-diff-toolbar">
        <span className="wb-diff-summary">
          <FileDiff size={14} aria-hidden="true" />
          <strong>{text.worktreeDiff}</strong>
          {files ? <span className="wb-badge">{files.length}</span> : null}
        </span>
        <button type="button" className="wb-btn wb-btn--ghost" disabled={loading} onClick={() => void loadDiff()}>
          <RefreshCw size={13} aria-hidden="true" />
          {text.diffRefresh}
        </button>
      </div>

      {loading ? <p className="wb-empty" role="status">{text.diffLoading}</p> : null}
      {error ? <p className="wb-error" role="alert">{error}</p> : null}
      {!loading && !error && files?.length === 0 ? <p className="wb-empty" role="status">{text.diffEmpty}</p> : null}

      {!loading && files && files.length > 0 ? (
        <div className="wb-diff-split">
          <ul className="wb-diff-files" aria-label={text.worktreeDiff}>
            {files.map((file) => (
              <li key={file.path}>
                <button
                  type="button"
                  className="wb-diff-file-btn"
                  data-selected={file.path === activeFile?.path ? "true" : undefined}
                  onClick={() => setSelectedPath(file.path)}
                >
                  <span className="wb-diff-file-path" title={file.path}>{file.path}</span>
                  <span className="wb-diff-file-stats">
                    {file.added > 0 ? <span className="wb-diff-stat-add">+{file.added}</span> : null}
                    {file.removed > 0 ? <span className="wb-diff-stat-del">-{file.removed}</span> : null}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {activeFile ? (
            <div className="wb-diff-code" role="region" aria-label={activeFile.path}>
              <div className="wb-diff-code-head">
                <code>{activeFile.path}</code>
                <span className="wb-badge">{activeFile.status}</span>
              </div>
              <pre className="wb-diff-pre">
                {(activeFile.diff || "").split("\n").map((line, index) => {
                  const kind = line.startsWith("+") && !line.startsWith("+++") ? "add"
                    : line.startsWith("-") && !line.startsWith("---") ? "del"
                    : line.startsWith("@@") ? "hunk" : "ctx";
                  return (
                    <span key={index} className="wb-diff-line" data-kind={kind}>
                      {line}
                      {"\n"}
                    </span>
                  );
                })}
              </pre>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Interactive Live Swarm DAG / Execution Trace Tree with per-worker telemetry
 * (tokens, latency, estimated cost), inline steering, and embedded worktree diff.
 */
export function MissionDagView({ mission, locale, revision, now }: {
  mission: WorkbenchMission;
  locale: Locale;
  revision: number;
  now: number;
}) {
  const text = missionText(locale);
  const steerInputId = useId();
  const [viewMode, setViewMode] = useState<DagViewMode>("dag");
  const [telemetry, setTelemetry] = useState<MissionTelemetrySnapshot | null>(null);
  const [selectedKey, setSelectedKey] = useState<string>(() => mission.tasks[0]?.key ?? "");
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("live");
  const [steerDraft, setSteerDraft] = useState("");
  const [steerStatus, setSteerStatus] = useState("");
  const [steering, setSteering] = useState(false);

  const hasLiveWorker = mission.tasks.some(({ task }) => task && LIVE_STATES.has(task.state));

  useEffect(() => {
    setSelectedKey((prev) => (prev && mission.tasks.some((item) => item.key === prev) ? prev : mission.tasks[0]?.key ?? ""));
  }, [mission.id, mission.tasks]);

  useEffect(() => {
    const readTelemetry = window.beichen.missionControl?.telemetry;
    if (!readTelemetry) {
      setTelemetry(null);
      return;
    }
    let active = true;
    const fetchSnapshot = () => {
      void readTelemetry(mission.id).then(
        (snapshot) => { if (active) setTelemetry(snapshot); },
        () => { if (active) setTelemetry(null); },
      );
    };
    fetchSnapshot();
    if (!hasLiveWorker) return () => { active = false; };
    const timer = window.setInterval(fetchSnapshot, 1500);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [mission.id, revision, hasLiveWorker]);

  const telemetryByTaskId = useMemo(() => {
    const map = new Map<string, MissionTelemetryTask>();
    for (const item of telemetry?.tasks ?? []) {
      map.set(item.taskId, item);
    }
    return map;
  }, [telemetry]);

  const dagInputs = useMemo(
    () => mission.tasks.map((row) => {
      const taskId = row.task?.id ?? row.key;
      const roleLabel = row.agentName
        ? (locale === "zh" && row.agentNameZh ? row.agentNameZh : row.agentName)
        : row.agentId
          ? `@agent:${row.agentId}`
          : text[row.role];
      return {
        id: taskId,
        key: row.key,
        title: row.title,
        role: roleLabel,
        state: row.task?.state ?? "draft",
        dependsOn: row.dependsOn,
      };
    }),
    [mission.tasks, locale, text],
  );

  const layout = useMemo(() => computeMissionDagLayout(dagInputs), [dagInputs]);
  const selectedRow = mission.tasks.find((row) => row.key === selectedKey) ?? mission.tasks[0] ?? null;
  const selectedObserved = selectedRow?.task ?? null;
  const selectedTelemetry = selectedRow ? telemetryByTaskId.get(selectedObserved?.id ?? selectedRow.key) ?? null : null;

  const totalInput = telemetry?.totalInputTokens ?? mission.tasks.reduce((sum, row) => sum + (row.task?.run?.tokens.input ?? 0), 0);
  const totalOutput = telemetry?.totalOutputTokens ?? mission.tasks.reduce((sum, row) => sum + (row.task?.run?.tokens.output ?? 0), 0);
  const totalCost = telemetry?.totalEstimatedCostUsd ?? 0;
  const elapsedMs = telemetry?.elapsedMs ?? 0;
  const completedCount = mission.tasks.filter(({ task }) => task?.state === "completed").length;

  const traceBounds = useMemo(() => {
    let minStart = Infinity;
    let maxEnd = 0;
    for (const row of mission.tasks) {
      const s = row.task?.startedAt;
      const e = row.task?.finishedAt ?? (row.task && LIVE_STATES.has(row.task.state) ? now : s);
      if (s && s < minStart) minStart = s;
      if (e && e > maxEnd) maxEnd = e;
    }
    if (!Number.isFinite(minStart) || maxEnd <= minStart) {
      return { start: 0, span: 1 };
    }
    return { start: minStart, span: Math.max(1, maxEnd - minStart) };
  }, [mission.tasks, now]);

  async function sendInlineSteer(event: FormEvent) {
    event.preventDefault();
    const textValue = steerDraft.trim();
    const sendFn = window.beichen.messageWorkbenchMissionWorker;
    if (!selectedObserved || !textValue || !sendFn || steering) return;
    setSteering(true);
    setSteerStatus("");
    try {
      await sendFn({ taskId: selectedObserved.id, text: textValue });
      setSteerDraft("");
      setSteerStatus(text.steerSent);
    } catch {
      setSteerStatus(text.steerFailed);
    } finally {
      setSteering(false);
    }
  }

  return (
    <section className="wb-dag-shell" data-mission-dag={mission.id} aria-label={text.viewDag}>
      <div className="wb-telemetry-bar">
        <div className="wb-telemetry-metrics">
          <div className="wb-telemetry-chip" data-metric="workers">
            <Cpu size={13} aria-hidden="true" />
            <span>{text.metricWorkers}</span>
            <strong>{completedCount}/{mission.tasks.length}</strong>
          </div>
          <div className="wb-telemetry-chip" data-metric="tokens">
            <Activity size={13} aria-hidden="true" />
            <span>{text.metricTokens}</span>
            <strong>
              {formatMissionTokens(totalInput + totalOutput, locale)}
              <small> ({text.metricIn} {formatMissionTokens(totalInput, locale)} / {text.metricOut} {formatMissionTokens(totalOutput, locale)})</small>
            </strong>
          </div>
          <div className="wb-telemetry-chip" data-metric="cost">
            <Coins size={13} aria-hidden="true" />
            <span>{text.metricCost}</span>
            <strong>{formatUsd(totalCost)}</strong>
          </div>
          <div className="wb-telemetry-chip" data-metric="elapsed">
            <Timer size={13} aria-hidden="true" />
            <span>{text.metricElapsed}</span>
            <strong>{elapsedMs > 0 ? missionDuration(text, elapsedMs) : "—"}</strong>
          </div>
        </div>
        <div className="wb-segmented" role="group" aria-label={text.viewDag}>
          <button type="button" className="wb-segment" aria-pressed={viewMode === "dag"} onClick={() => setViewMode("dag")}>
            <GitBranch size={13} aria-hidden="true" />
            {text.dagGraph}
          </button>
          <button type="button" className="wb-segment" aria-pressed={viewMode === "trace"} onClick={() => setViewMode("trace")}>
            <ListTree size={13} aria-hidden="true" />
            {text.traceTree}
          </button>
        </div>
      </div>

      {viewMode === "dag" ? (
        <div className="wb-dag-viewport" role="region" aria-label={text.dagGraph}>
          <div className="wb-dag-stage" style={{ width: `${Math.max(layout.width, 320)}px`, height: `${Math.max(layout.height, 140)}px` }}>
            <svg className="wb-dag-svg" width={layout.width} height={layout.height} aria-hidden="true">
              {layout.edges.map((edge) => (
                <path
                  key={edge.id}
                  d={edge.path}
                  className="wb-dag-edge"
                  data-from-state={missionTone(edge.fromState)}
                  data-to-state={missionTone(edge.toState)}
                />
              ))}
            </svg>
            {layout.nodes.map((node) => {
              const row = mission.tasks.find((item) => item.key === node.key);
              const observed = row?.task ?? null;
              const stats = telemetryByTaskId.get(node.id);
              const inTok = stats?.inputTokens ?? observed?.run?.tokens.input ?? 0;
              const outTok = stats?.outputTokens ?? observed?.run?.tokens.output ?? 0;
              const nodeElapsed = observed?.startedAt
                ? (observed.finishedAt ?? (LIVE_STATES.has(observed.state) ? now : observed.startedAt)) - observed.startedAt
                : 0;
              const isSelected = node.key === selectedRow?.key;
              return (
                <button
                  key={node.id}
                  type="button"
                  className="wb-dag-node"
                  data-dag-node={node.key}
                  data-state={node.state}
                  data-tone={missionTone(node.state)}
                  data-selected={isSelected ? "true" : undefined}
                  style={{ left: `${node.x}px`, top: `${node.y}px`, width: `${node.width}px`, height: `${node.height}px` }}
                  onClick={() => setSelectedKey(node.key)}
                >
                  <div className="wb-dag-node-top">
                    <DagStateIcon state={node.state} />
                    <strong className="wb-dag-node-title" title={node.title}>{node.title}</strong>
                  </div>
                  <div className="wb-dag-node-sub">
                    <span className="wb-badge">{node.role}</span>
                    <span>{(text as Record<string, string>)[node.state] ?? node.state}</span>
                  </div>
                  <div className="wb-dag-node-metrics">
                    <span>{formatMissionTokens(inTok + outTok, locale)} tok</span>
                    <span>{stats?.latencyMs ? formatLatencyMs(stats.latencyMs) : (nodeElapsed > 0 ? missionDuration(text, nodeElapsed) : "—")}</span>
                    <span>{formatUsd(stats?.estimatedCostUsd ?? 0)}</span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="wb-trace-list" role="region" aria-label={text.traceTree}>
          {layout.nodes.map((node) => {
            const row = mission.tasks.find((item) => item.key === node.key);
            const observed = row?.task ?? null;
            const stats = telemetryByTaskId.get(node.id);
            const inTok = stats?.inputTokens ?? observed?.run?.tokens.input ?? 0;
            const outTok = stats?.outputTokens ?? observed?.run?.tokens.output ?? 0;
            const s = observed?.startedAt;
            const e = observed?.finishedAt ?? (observed && LIVE_STATES.has(observed.state) ? now : s);
            const leftPct = s && traceBounds.start > 0 ? Math.min(96, Math.max(0, ((s - traceBounds.start) / traceBounds.span) * 100)) : 0;
            const widthPct = s && e && traceBounds.start > 0 ? Math.max(4, Math.min(100 - leftPct, ((e - s) / traceBounds.span) * 100)) : 0;
            return (
              <button
                key={node.id}
                type="button"
                className="wb-trace-row"
                data-trace-node={node.key}
                data-selected={node.key === selectedRow?.key ? "true" : undefined}
                onClick={() => setSelectedKey(node.key)}
              >
                <div className="wb-trace-label" style={{ paddingInlineStart: `${node.layer * 16}px` }}>
                  <DagStateIcon state={node.state} />
                  <strong>{node.title}</strong>
                  <span className="wb-badge">{node.role}</span>
                </div>
                <div className="wb-trace-bar-track" aria-hidden="true">
                  {widthPct > 0 ? (
                    <span
                      className="wb-trace-bar"
                      data-tone={missionTone(node.state)}
                      style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                    />
                  ) : null}
                </div>
                <div className="wb-trace-metrics">
                  <span>{formatMissionTokens(inTok + outTok, locale)} tok</span>
                  <span>{formatLatencyMs(stats?.latencyMs ?? 0)}</span>
                  <span>{formatUsd(stats?.estimatedCostUsd ?? 0)}</span>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {selectedRow ? (
        <div className="wb-dag-inspector" data-dag-inspector={selectedRow.key}>
          <div className="wb-dag-inspector-head">
            <div className="wb-dag-inspector-title">
              <DagStateIcon state={selectedObserved?.state ?? "draft"} />
              <strong>{selectedRow.title}</strong>
              <span className="wb-badge">
                {selectedRow.agentName
                  ? (locale === "zh" && selectedRow.agentNameZh ? selectedRow.agentNameZh : selectedRow.agentName)
                  : text[selectedRow.role]}
              </span>
              {selectedObserved?.state === "awaiting_input" ? (
                <MissionAnswerButton taskId={selectedObserved.id} locale={locale} />
              ) : null}
            </div>
            <div className="wb-tabs" role="tablist" aria-label={selectedRow.title}>
              <button type="button" role="tab" className="wb-tab" aria-selected={inspectorTab === "live"} onClick={() => setInspectorTab("live")}>
                {text.tabLive}
              </button>
              <button type="button" role="tab" className="wb-tab" aria-selected={inspectorTab === "diff"} onClick={() => setInspectorTab("diff")}>
                {text.tabDiff}
              </button>
              <button type="button" role="tab" className="wb-tab" aria-selected={inspectorTab === "result"} onClick={() => setInspectorTab("result")}>
                {text.tabResult}
              </button>
            </div>
          </div>

          {inspectorTab === "live" ? (
            <div className="wb-dag-inspector-body" role="tabpanel">
              {selectedObserved && window.beichen.messageWorkbenchMissionWorker ? (
                <form className="wb-dag-steer-form" onSubmit={(event) => void sendInlineSteer(event)}>
                  <label htmlFor={steerInputId} className="wb-dag-steer-label">{text.steerLabel}</label>
                  <input
                    id={steerInputId}
                    className="wb-input"
                    data-field="inline-steer"
                    value={steerDraft}
                    maxLength={2000}
                    disabled={selectedObserved.state !== "running" || steering}
                    placeholder={selectedObserved.state === "running" ? text.steerPlaceholder : text.steerStopped}
                    onChange={(event) => setSteerDraft(event.currentTarget.value)}
                  />
                  <button
                    type="submit"
                    className="wb-btn wb-btn--primary"
                    disabled={selectedObserved.state !== "running" || steering || !steerDraft.trim()}
                  >
                    <Send size={13} aria-hidden="true" />
                    {text.steerSend}
                  </button>
                </form>
              ) : null}
              {steerStatus ? <p className="wb-mission-live-note" role="status">{steerStatus}</p> : null}
              {selectedObserved ? (
                <MissionLiveOutput taskId={selectedObserved.id} title={selectedRow.title} locale={locale} defaultOpen />
              ) : (
                <p className="wb-empty">{text.selectNodeHint}</p>
              )}
            </div>
          ) : null}

          {inspectorTab === "diff" ? (
            <div className="wb-dag-inspector-body" role="tabpanel">
              {selectedObserved ? (
                <MissionTaskDiffViewer taskId={selectedObserved.id} locale={locale} />
              ) : (
                <p className="wb-empty">{text.diffEmpty}</p>
              )}
            </div>
          ) : null}

          {inspectorTab === "result" ? (
            <div className="wb-dag-inspector-body" role="tabpanel">
              <dl className="wb-dag-metrics-grid">
                <div>
                  <dt>{text.metricIn}</dt>
                  <dd>{formatMissionTokens(selectedTelemetry?.inputTokens ?? selectedObserved?.run?.tokens.input ?? 0, locale)}</dd>
                </div>
                <div>
                  <dt>{text.metricOut}</dt>
                  <dd>{formatMissionTokens(selectedTelemetry?.outputTokens ?? selectedObserved?.run?.tokens.output ?? 0, locale)}</dd>
                </div>
                <div>
                  <dt>{text.metricLatency}</dt>
                  <dd>{formatLatencyMs(selectedTelemetry?.latencyMs ?? 0)}</dd>
                </div>
                <div>
                  <dt>{text.metricCost}</dt>
                  <dd>{formatUsd(selectedTelemetry?.estimatedCostUsd ?? 0)}</dd>
                </div>
              </dl>
              {selectedObserved ? (
                <MissionTaskResultView result={selectedObserved.result} state={selectedObserved.state} locale={locale} />
              ) : (
                <p className="wb-empty">{text.runLogEmpty}</p>
              )}
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
