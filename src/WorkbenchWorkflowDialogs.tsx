import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { WorkbenchDialog } from "./WorkbenchControls";
import type { ArtifactMetadata } from "../electron/artifacts/contracts";
import type {
  Workflow, WorkflowArtifactPointer, WorkflowCapabilities, WorkflowCommand, WorkflowDraftInput, WorkflowModel,
  WorkflowPlannerInput, WorkflowPolicy, WorkflowRole, WorkflowStepInput,
} from "../electron/workflows/contracts";
import type { ModelInfo } from "./types";
import type { MissionApproval, MissionApprovalReply } from "./missionTypes";
import type { WorkflowCopy } from "./workbenchWorkflowCopy";
import { readyAuthoredWorkflow, workflowEntry } from "./workbenchWorkflowState";

export const artifactPointer = ({ id, revision, contentHash }: ArtifactMetadata): WorkflowArtifactPointer => ({ id, revision, contentHash });
const modelKey = ({ provider, modelId }: WorkflowModel) => JSON.stringify([provider, modelId]);
const ROLE_OPTIONS: WorkflowRole[] = ["planner", "executor", "reviewer"];

interface ModelSettings {
  models: ModelInfo[];
  currentModel?: WorkflowModel;
  allowedThinkingLevels?: string[];
}

function ModelPicker({ label, value, change, copy, models, currentModel, allowedThinkingLevels }: ModelSettings & {
  label: string; value?: WorkflowModel; change: (value?: WorkflowModel) => void; copy: WorkflowCopy;
}) {
  const isCurrent = value && currentModel && modelKey(value) === modelKey(currentModel);
  const present = value && models.find((item) => item.provider === value.provider && item.id === value.modelId);
  const levels = [...new Set(["off", ...(isCurrent ? allowedThinkingLevels ?? [] : present?.reasoning ? ["minimal", "low", "medium", "high"] : []), ...(value ? [value.thinkingLevel] : [])])];
  return <div className="wb-workflow-form-row">
    <label>{label}<select value={value ? modelKey(value) : ""} onChange={(event) => {
      const model = models.find((entry) => JSON.stringify([entry.provider, entry.id]) === event.currentTarget.value);
      if (!model) { change(undefined); return; }
      const active = currentModel?.provider === model.provider && currentModel.modelId === model.id;
      change({ provider: model.provider, modelId: model.id, thinkingLevel: active ? currentModel.thinkingLevel : "off" });
    }}>
      <option value="">{copy.chooseModel}</option>
      {value && !present ? <option value={modelKey(value)}>{value.modelId} · {value.provider}</option> : null}
      {models.map((item) => <option key={JSON.stringify([item.provider, item.id])} value={JSON.stringify([item.provider, item.id])}>
        {item.name} · {item.provider}
      </option>)}
    </select></label>
    {value && levels.length > 1 ? <label>{copy.thinking}<select value={value.thinkingLevel}
      onChange={(event) => change({ ...value, thinkingLevel: event.currentTarget.value })}>
      {levels.map((level) => <option key={level} value={level}>{level}</option>)}
    </select></label> : null}
  </div>;
}

type CreateRequest = { kind: "workflow"; input: WorkflowDraftInput } | { kind: "planner"; input: WorkflowPlannerInput };
const split = (value: string, separator: string) => [...new Set(value.split(separator).map((item) => item.trim()).filter(Boolean))];
type FormStep = WorkflowStepInput & { row: number; dependencyText: string; pathText: string; commandText?: string };

export function WorkflowCreateDialog({ copy, intent, capabilities, planArtifacts, modelSettings, busy, issue, close, save }: {
  copy: WorkflowCopy; intent?: WorkflowCommand; capabilities: WorkflowCapabilities; planArtifacts: ArtifactMetadata<"plan">[];
  modelSettings: ModelSettings; busy: boolean; issue?: string; close: () => void; save: (draft: CreateRequest) => Promise<void>;
}) {
  const [mode, setMode] = useState<"authored" | "planner" | "plan">(workflowEntry(intent));
  const [title, setTitle] = useState("");
  const [goal, setGoal] = useState(intent?.initialText ?? "");
  const [planner, setPlanner] = useState(modelSettings.currentModel);
  const [executor, setExecutor] = useState(modelSettings.currentModel);
  const [reviewer, setReviewer] = useState<WorkflowModel>();
  const [selected, setSelected] = useState(planArtifacts[0]?.id ?? "");
  const [tasks, setTasks] = useState<FormStep[]>([{
    row: 1, dependencyText: "", pathText: "", key: "task-1", title: "", role: "executor", text: intent?.mode === "authored" ? intent.initialText : "",
    dependsOn: [], fileScope: [], model: modelSettings.currentModel,
  }]);
  const [nextTask, setNextTask] = useState(2);
  const [notice, setNotice] = useState("");
  const updateTask = (index: number, patch: Partial<FormStep>) =>
    setTasks((current) => current.map((task, position) => position === index ? { ...task, ...patch } : task));

  return <WorkbenchDialog label={copy.create} close={close} className="wb-workflow-dialog">
    <form className="wb-session-editor wb-workflow-form" onSubmit={async (event) => {
      event.preventDefault();
      if (busy) return;
      setNotice("");
      if (mode === "planner") {
        if (!planner || !executor || !title.trim() || !goal.trim() || !capabilities.plannerArtifacts) { setNotice(copy.formInvalid); return; }
        await save({ kind: "planner", input: { title, goal, models: { planner, executor, ...(reviewer ? { reviewer } : {}) } } });
      } else if (mode === "plan") {
        const artifact = planArtifacts.find((item) => item.id === selected);
        if (!artifact || !executor) { setNotice(copy.formInvalid); return; }
        await save({ kind: "workflow", input: { source: "plan", title: title.trim() || undefined, artifact: artifactPointer(artifact), models: { executor } } });
      } else {
        const steps = tasks.map(({ row, dependencyText, pathText, commandText, ...task }) => {
          const commands = task.role === "executor" ? split(commandText ?? "", "\n") : [];
          return { ...task, dependsOn: split(dependencyText, ","), fileScope: split(pathText, "\n"), ...(commands.length ? { commands } : {}) };
        });
        if (!readyAuthoredWorkflow(title, steps)) { setNotice(copy.formInvalid); return; }
        await save({ kind: "workflow", input: { source: "authored", title, tasks: steps } });
      }
    }}>
      <h2>{mode === "planner" && intent?.mode === "swarm" ? copy.swarm : copy.create}</h2>
      <div className="wb-workflow-form-row"><label>{copy.plan}
        <select value={mode} onChange={(event) => setMode(event.currentTarget.value as typeof mode)}>
          <option value="authored">{copy.authored}</option>
          <option value="planner" disabled={!capabilities.plannerArtifacts}>{copy.planner}</option>
          {planArtifacts.length ? <option value="plan">{copy.plan}</option> : null}
        </select></label>
        <label>{copy.name}<input maxLength={120} autoFocus required={mode !== "plan"}
          value={title} onChange={(event) => setTitle(event.currentTarget.value)} /></label>
      </div>
      {mode === "planner" ? <>
        {!capabilities.plannerArtifacts ? <p role="status">{copy.plannerUnavailable}</p> : null}
        <label>{copy.goal}<textarea required maxLength={16_384} rows={4} value={goal} onChange={(event) => setGoal(event.currentTarget.value)} /></label>
        <ModelPicker {...modelSettings} copy={copy} label={copy.plannerModel} value={planner} change={setPlanner} />
        <ModelPicker {...modelSettings} copy={copy} label={copy.executorModel} value={executor} change={setExecutor} />
        <ModelPicker {...modelSettings} copy={copy} label={copy.reviewerModel} value={reviewer} change={setReviewer} />
      </> : null}
      {mode === "plan" ? <>
        <label>{copy.choose}<select value={selected} onChange={(event) => setSelected(event.currentTarget.value)}>
          {planArtifacts.map((item) => <option key={item.id} value={item.id}>{item.title} · {copy.sourceRevision} {item.revision}</option>)}
        </select></label>
        <ModelPicker {...modelSettings} copy={copy} label={copy.executorModel} value={executor} change={setExecutor} />
      </> : null}
      {mode === "authored" ? <>
        {tasks.map((task, index) => <fieldset key={task.row}>
          <legend>{task.title || copy.step + " " + (index + 1)}</legend>
          <div className="wb-workflow-form-row">
            <label>{copy.key}<input required maxLength={96} value={task.key} onChange={(event) => updateTask(index, { key: event.currentTarget.value })} /></label>
            <label>{copy.name}<input required maxLength={120} value={task.title} onChange={(event) => updateTask(index, { title: event.currentTarget.value })} /></label>
            <label>{copy.role}<select value={task.role} onChange={(event) => updateTask(index, { role: event.currentTarget.value as WorkflowRole })}>
              {ROLE_OPTIONS.map((role) => <option key={role} value={role}>{copy[role]}</option>)}
            </select></label>
            {tasks.length > 1 ? <button className="wb-icon-btn" type="button" title={copy.remove} aria-label={copy.remove} onClick={() => {
              setTasks((current) => current.filter((_, at) => at !== index).map((item) =>
                ({ ...item, dependencyText: split(item.dependencyText, ",").filter((key) => key !== task.key).join(", ") })));
            }}><Trash2 size={14} /></button> : null}
          </div>
          <label>{copy.instructions}<textarea required rows={2} maxLength={32_000} value={task.text}
            onChange={(event) => updateTask(index, { text: event.currentTarget.value })} /></label>
          <div className="wb-workflow-form-row">
            <label>{copy.depends}<input value={task.dependencyText} onChange={(event) => updateTask(index, { dependencyText: event.currentTarget.value })} /></label>
            <label>{copy.paths}<textarea rows={2} value={task.pathText} onChange={(event) => updateTask(index, { pathText: event.currentTarget.value })} /></label>
          </div>
          {task.role === "executor" ? <label>{copy.commands}<textarea rows={2} spellCheck={false} aria-describedby={`wb-workflow-commands-${task.row}`}
            value={task.commandText ?? ""} onChange={(event) => updateTask(index, { commandText: event.currentTarget.value })} />
            <small id={`wb-workflow-commands-${task.row}`}>{copy.commandsHelp}</small></label> : null}
          <ModelPicker {...modelSettings} copy={copy} label={copy.chooseModel} value={task.model} change={(model) => updateTask(index, { model })} />
        </fieldset>)}
        <button className="wb-btn" type="button" disabled={tasks.length >= 50} onClick={() => {
          setTasks((current) => [...current, { row: nextTask, dependencyText: "", pathText: "", key: "task-" + nextTask, title: "", text: "", role: "executor", model: modelSettings.currentModel }]);
          setNextTask(nextTask + 1);
        }}><Plus size={14} />{copy.add}</button>
      </> : null}
      {notice || issue ? <p className="wb-error" role="alert">{notice || issue}</p> : null}
      <div className="wb-modal-actions"><button className="wb-btn" type="button" onClick={close}>{copy.close}</button>
        <button className="wb-btn wb-btn--primary" type="submit" disabled={busy || mode === "planner" && !capabilities.plannerArtifacts}>{copy.save}</button></div>
    </form>
  </WorkbenchDialog>;
}

export function WorkflowArtifactDialog({ copy, title, artifacts, empty, busy, issue, close, submit }: {
  copy: WorkflowCopy; title: string; artifacts: ArtifactMetadata[]; empty: string; busy: boolean;
  issue?: string; close: () => void; submit: (pointer: WorkflowArtifactPointer) => Promise<void>;
}) {
  const [selected, setSelected] = useState(artifacts[0]?.id ?? "");
  return <WorkbenchDialog label={title} close={close} className="wb-workflow-dialog">
    <form className="wb-session-editor wb-workflow-form" onSubmit={async (event) => {
      event.preventDefault();
      const artifact = artifacts.find((item) => item.id === selected);
      if (artifact && !busy) await submit(artifactPointer(artifact));
    }}>
      <h2>{title}</h2>
      {artifacts.length ? <label>{copy.choose}<select value={selected} onChange={(event) => setSelected(event.currentTarget.value)}>
        {artifacts.map((artifact) => <option key={artifact.id} value={artifact.id}>{artifact.title} · {copy.sourceRevision} {artifact.revision}</option>)}
      </select></label> : <p role="status">{empty}</p>}
      {issue ? <p className="wb-error" role="alert">{issue}</p> : null}
      <div className="wb-modal-actions"><button className="wb-btn" type="button" onClick={close}>{copy.close}</button>
        {artifacts.length ? <button className="wb-btn wb-btn--primary" type="submit" disabled={busy || !selected}>{title}</button> : null}</div>
    </form>
  </WorkbenchDialog>;
}

// r3-missions: the project rules and lifecycle hooks workers will carry, as approved.
function WorkflowPolicyView({ copy, policy }: { copy: WorkflowCopy; policy: WorkflowPolicy }) {
  const count = (template: string, n: number) => template.replace("{n}", String(n));
  return <section className="wb-workflow-policy" aria-label={copy.workerPolicy}>
    <h5>{copy.workerPolicy}</h5>
    <p className="wb-workflow-meta">{copy.workerPolicyHelp}</p>
    <h6>{count(copy.workerPolicyRules, policy.rules.count)} <code className="wb-workflow-hash" title={policy.rules.digest}>{policy.rules.digest.slice(0, 12)}</code></h6>
    {policy.rules.sources.length ? <ul>{policy.rules.sources.map((rule) => <li key={rule.source} title={"sha256 " + rule.sha256}>
      <code>{rule.source}</code> · {rule.standard}</li>)}</ul> : <p className="wb-workflow-meta">{copy.workerPolicyNoRules}</p>}
    <h6>{count(copy.workerPolicyHooks, policy.hooks.count)} <code className="wb-workflow-hash" title={policy.hooks.digest}>{policy.hooks.digest.slice(0, 12)}</code></h6>
    {policy.hooks.hooks.length ? <ul>{policy.hooks.hooks.map((hook) => <li key={hook.revision} title={hook.revision}>
      {hook.label} · <code>{hook.event}{hook.tool ? " · " + hook.tool : ""}</code></li>)}</ul> : <p className="wb-workflow-meta">{copy.workerPolicyNoHooks}</p>}
  </section>;
}

export function WorkflowReviewDialog({ copy, workflow, busy, issue, close, approve }: {
  copy: WorkflowCopy; workflow: Workflow; busy: boolean; issue?: string; close: () => void; approve: () => void;
}) {
  return <WorkbenchDialog label={copy.approve} close={close} className="wb-workflow-dialog">
    <div className="wb-session-editor wb-workflow-form">
      <h2>{workflow.title}</h2><p className="wb-workflow-meta">{copy.approvalHelp}</p>
      <code className="wb-workflow-hash">{workflow.contentHash}</code>
      {workflow.origin.kind === "plan" ? <p className="wb-workflow-meta">{copy.sourceRevision} {workflow.origin.artifact.revision}
        <code className="wb-workflow-hash">{workflow.origin.artifact.contentHash}</code></p> : null}
      {workflow.origin.kind === "plan" ? <p className="wb-workflow-meta">{copy.modules} · {workflow.tasks.length}</p> : null}
      {workflow.tasks.map((step) => <details key={step.key} className="wb-workflow-step" data-task-key={step.key}>
        <summary>{step.title} · {copy[step.role]} · {step.model.modelId} · {step.model.thinkingLevel}{step.component ? " · " + copy.ownCheckout : ""}</summary>
        {step.dependsOn.length ? <code>{step.dependsOn.join(", ")}</code> : null}
        <p>{step.text}</p>
        {step.fileScope.length ? <><h5>{copy.impact}</h5>
          <code>{(step.writeScope?.map(({ path, kind }) => kind === "directory" ? path + "/" : path) ?? step.fileScope).join("\n")}</code></> : null}
        {step.verification?.length ? <><h5>{copy.checks}</h5><ul className="wb-workflow-checks">
          {step.verification.map((check, index) => <li key={index}>{check}</li>)}</ul></> : null}
        {step.commands?.length ? <><h5>{copy.commands}</h5><ul className="wb-workflow-commands">
          {step.commands.map((command) => <li key={command}><code>{command}</code></li>)}</ul></> : null}
      </details>)}
      {workflow.policy ? <WorkflowPolicyView copy={copy} policy={workflow.policy} /> : null}
      {issue ? <p className="wb-error" role="alert">{issue}</p> : null}
      <div className="wb-modal-actions"><button className="wb-btn" type="button" onClick={close}>{copy.close}</button>
        <button className="wb-btn" type="button" disabled={busy} onClick={approve}>{copy.reviewed}</button></div>
    </div>
  </WorkbenchDialog>;
}

export function WorkflowApprovalDialog({ copy, approval, busy, issue, close, submit }: {
  copy: WorkflowCopy; approval: MissionApproval; busy: boolean; issue?: string; close: () => void;
  submit: (reply: MissionApprovalReply) => void;
}) {
  const [value, setValue] = useState(approval.method === "select" ? approval.options?.[0] ?? "" : approval.prefill ?? "");
  const reply = (fields: Omit<MissionApprovalReply, "taskId" | "requestId">) =>
    submit({ taskId: approval.taskId, requestId: approval.id, ...fields });
  return <WorkbenchDialog label={approval.title} close={close} className="wb-workflow-dialog">
    <form className="wb-session-editor wb-workflow-form" onSubmit={(event) => {
      event.preventDefault();
      reply(approval.method === "confirm" ? { confirmed: true } : { value });
    }}>
      <h2>{approval.title}</h2>{approval.message ? <p>{approval.message}</p> : null}
      {approval.method === "select" ? <select value={value} onChange={(event) => setValue(event.currentTarget.value)}>
        {approval.options?.map((option) => <option key={option}>{option}</option>)}</select> : null}
      {approval.method === "input" || approval.method === "editor" ? <textarea rows={approval.method === "editor" ? 6 : 2}
        value={value} onChange={(event) => setValue(event.currentTarget.value)} /> : null}
      {issue ? <p className="wb-error" role="alert">{issue}</p> : null}
      <div className="wb-modal-actions"><button className="wb-btn" type="button" onClick={close}>{copy.close}</button>
        <button className="wb-btn" type="button" disabled={busy} onClick={() => reply(approval.method === "confirm" ? { confirmed: false } : { cancelled: true })}>
          {approval.method === "confirm" ? copy.deny : copy.cancel}</button>
        <button className="wb-btn wb-btn--primary" type="submit" disabled={busy || approval.state !== "pending"}>{approval.method === "confirm" ? copy.allow : copy.send}</button></div>
    </form>
  </WorkbenchDialog>;
}
