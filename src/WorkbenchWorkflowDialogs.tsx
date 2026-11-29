import { useState } from "react";
import { Plus, Trash2, X } from "lucide-react";
import { WorkbenchDialog } from "./WorkbenchControls";
import { MenuSelect } from "./design/MenuSelect";
import type { ArtifactMetadata } from "../electron/artifacts/contracts";
import type {
  Workflow, WorkflowArtifactPointer, WorkflowCapabilities, WorkflowCommand, WorkflowDraftInput, WorkflowModel,
  WorkflowPlannerInput, WorkflowPolicy, WorkflowRole, WorkflowStepInput,
} from "../electron/workflows/contracts";
import type { ModelInfo } from "./types";
import type { WorkflowCopy } from "./workbenchWorkflowCopy";
import { readyAuthoredWorkflow, workflowEntry } from "./workbenchWorkflowState";
import { missionThinkingLevels } from "./missionState";

export const artifactPointer = ({ id, revision, contentHash }: ArtifactMetadata): WorkflowArtifactPointer => ({ id, revision, contentHash });
const modelKey = ({ provider, modelId }: WorkflowModel) => JSON.stringify([provider, modelId]);
const ROLE_OPTIONS: WorkflowRole[] = ["planner", "executor", "reviewer"];

interface ModelSettings {
  models: ModelInfo[];
  currentModel?: WorkflowModel;
  allowedThinkingLevels?: string[];
}

/** A model and its thinking level, on the kit's select (the one menu), with sentence-case level names. */
function ModelPicker({ label, field, value, change, copy, models, currentModel, allowedThinkingLevels }: ModelSettings & {
  label: string; field: string; value?: WorkflowModel; change: (value?: WorkflowModel) => void; copy: WorkflowCopy;
}) {
  const present = value && models.find((item) => item.provider === value.provider && item.id === value.modelId);
  const levels = value ? missionThinkingLevels(value, models, currentModel, allowedThinkingLevels ?? []) : [];
  const levelName = (level: string) => (copy.levels as Record<string, string>)[level] ?? level;
  return <div className="wb-form-row">
    <div className="wb-field"><span>{label}</span>
      <MenuSelect label={label} field={field} value={value ? modelKey(value) : ""} onChange={(next) => {
        const model = models.find((entry) => JSON.stringify([entry.provider, entry.id]) === next);
        if (!model) { change(undefined); return; }
        const active = currentModel?.provider === model.provider && currentModel.modelId === model.id;
        change({ provider: model.provider, modelId: model.id, thinkingLevel: active ? currentModel.thinkingLevel : "off" });
      }} options={[{ value: "", label: copy.chooseModel },
        ...(value && !present ? [{ value: modelKey(value), label: value.modelId, detail: value.provider }] : []),
        ...models.map((item) => ({ value: JSON.stringify([item.provider, item.id]), label: item.name, detail: item.provider }))]} />
    </div>
    {value && levels.length > 1 ? <div className="wb-field"><span>{copy.thinking}</span>
      <MenuSelect label={copy.thinking} field={`${field}-thinking`} value={value.thinkingLevel} onChange={(level) => change({ ...value, thinkingLevel: level })}
        options={levels.map((level) => ({ value: level, label: levelName(level) }))} />
    </div> : null}
  </div>;
}

type CreateRequest = { kind: "workflow"; input: WorkflowDraftInput } | { kind: "planner"; input: WorkflowPlannerInput };
const split = (value: string, separator: string) => [...new Set(value.split(separator).map((item) => item.trim()).filter(Boolean))];
type FormStep = WorkflowStepInput & { row: number; dependencyText: string; pathText: string; commandText?: string };

/** The kit's dialog header: a title and a close button. */
function FormHeader({ title, copy, close, disabled }: { title: string; copy: WorkflowCopy; close: () => void; disabled?: boolean }) {
  return <header className="wb-form-header"><h2>{title}</h2>
    <button type="button" className="wb-icon-btn" aria-label={copy.close} title={copy.close} disabled={disabled} onClick={close}><X size={16} aria-hidden="true" /></button>
  </header>;
}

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
  const heading = mode === "planner" && intent?.mode === "swarm" ? copy.swarm : copy.create;

  return <WorkbenchDialog label={copy.create} close={() => { if (!busy) close(); }} className="wb-workflow-dialog">
    <form className="wb-form wb-workflow-form" aria-busy={busy || undefined} onSubmit={async (event) => {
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
      <FormHeader title={heading} copy={copy} close={close} disabled={busy} />
      <div className="wb-form-body">
        <div className="wb-form-row">
          <div className="wb-field"><span>{copy.template}</span>
            <MenuSelect label={copy.template} field="mode" value={mode} onChange={(value) => setMode(value as typeof mode)} options={[
              { value: "authored", label: copy.authored },
              ...(capabilities.plannerArtifacts ? [{ value: "planner", label: copy.planner }] : []),
              ...(planArtifacts.length ? [{ value: "plan", label: copy.plan }] : []),
            ]} />
          </div>
          <label className="wb-field">{copy.name}<input className="wb-input" data-field="title" maxLength={120} data-autofocus required={mode !== "plan"}
            value={title} onChange={(event) => setTitle(event.currentTarget.value)} /></label>
        </div>
        {mode === "planner" ? <>
          {!capabilities.plannerArtifacts ? <p className="wb-workflow-hint" role="status">{copy.plannerUnavailable}</p> : null}
          <label className="wb-field">{copy.goal}<textarea className="wb-textarea" data-field="goal" required maxLength={16_384} value={goal} onChange={(event) => setGoal(event.currentTarget.value)} /></label>
          <ModelPicker {...modelSettings} copy={copy} field="planner" label={copy.plannerModel} value={planner} change={setPlanner} />
          <ModelPicker {...modelSettings} copy={copy} field="executor" label={copy.executorModel} value={executor} change={setExecutor} />
          <ModelPicker {...modelSettings} copy={copy} field="reviewer" label={copy.reviewerModel} value={reviewer} change={setReviewer} />
        </> : null}
        {mode === "plan" ? <>
          <div className="wb-field"><span>{copy.choose}</span>
            <MenuSelect label={copy.choose} field="artifact" value={selected} onChange={setSelected}
              options={planArtifacts.map((item) => ({ value: item.id, label: item.title, detail: `${copy.sourceRevision} ${item.revision}` }))} />
          </div>
          <ModelPicker {...modelSettings} copy={copy} field="executor" label={copy.executorModel} value={executor} change={setExecutor} />
        </> : null}
        {mode === "authored" ? <>
          {tasks.map((task, index) => <fieldset className="wb-card" key={task.row} data-task-row={task.row}>
            <legend>{task.title.trim() || copy.step + " " + (index + 1)}</legend>
            <div className="wb-form-row">
              <label className="wb-field">{copy.name}<input className="wb-input" data-field="step-title" required maxLength={120} value={task.title} onChange={(event) => updateTask(index, { title: event.currentTarget.value })} /></label>
              <div className="wb-field wb-workflow-role"><span>{copy.role}</span>
                <MenuSelect label={copy.role} field="role" value={task.role} onChange={(value) => updateTask(index, { role: value as WorkflowRole })}
                  options={ROLE_OPTIONS.map((role) => ({ value: role, label: copy[role] }))} />
              </div>
              {tasks.length > 1 ? <button className="wb-icon-btn" type="button" title={copy.remove} aria-label={copy.remove} onClick={() => {
                setTasks((current) => current.filter((_, at) => at !== index).map((item) =>
                  ({ ...item, dependencyText: split(item.dependencyText, ",").filter((key) => key !== task.key).join(", ") })));
              }}><Trash2 size={16} aria-hidden="true" /></button> : null}
            </div>
            <label className="wb-field">{copy.instructions}<textarea className="wb-textarea" data-field="text" required maxLength={32_000} value={task.text}
              onChange={(event) => updateTask(index, { text: event.currentTarget.value })} /></label>
            <ModelPicker {...modelSettings} copy={copy} field="model" label={copy.chooseModel} value={task.model} change={(model) => updateTask(index, { model })} />
            <details className="wb-disclosure wb-workflow-advanced">
              <summary>{copy.advanced}</summary>
              <div className="wb-workflow-advanced-body">
                <label className="wb-field">{copy.key}<input className="wb-input" data-field="key" required maxLength={96} value={task.key} onChange={(event) => updateTask(index, { key: event.currentTarget.value })} /></label>
                <label className="wb-field">{copy.depends}<input className="wb-input" data-field="depends" value={task.dependencyText} onChange={(event) => updateTask(index, { dependencyText: event.currentTarget.value })} /></label>
                <label className="wb-field">{copy.paths}<textarea className="wb-textarea" data-field="paths" value={task.pathText} onChange={(event) => updateTask(index, { pathText: event.currentTarget.value })} /></label>
                {task.role === "executor" ? <label className="wb-field">{copy.commands}<textarea className="wb-textarea" data-field="commands" spellCheck={false} aria-describedby={`wb-workflow-commands-${task.row}`}
                  value={task.commandText ?? ""} onChange={(event) => updateTask(index, { commandText: event.currentTarget.value })} />
                  <small id={`wb-workflow-commands-${task.row}`}>{copy.commandsHelp}</small></label> : null}
              </div>
            </details>
          </fieldset>)}
          <button className="wb-btn wb-btn--ghost wb-workflow-add" type="button" disabled={busy || tasks.length >= 50} onClick={() => {
            setTasks((current) => [...current, { row: nextTask, dependencyText: "", pathText: "", key: "task-" + nextTask, title: "", text: "", role: "executor", model: modelSettings.currentModel }]);
            setNextTask(nextTask + 1);
          }}><Plus size={16} aria-hidden="true" />{copy.add}</button>
        </> : null}
        {notice || issue ? <p className="wb-error" role="alert">{notice || issue}</p> : null}
      </div>
      <footer className="wb-form-footer"><button className="wb-btn" type="button" disabled={busy} onClick={close}>{copy.cancel}</button>
        <button className="wb-btn wb-btn--primary" type="submit" disabled={busy || mode === "planner" && !capabilities.plannerArtifacts}>{copy.save}</button></footer>
    </form>
  </WorkbenchDialog>;
}

export function WorkflowArtifactDialog({ copy, title, artifacts, empty, busy, issue, close, submit }: {
  copy: WorkflowCopy; title: string; artifacts: ArtifactMetadata[]; empty: string; busy: boolean;
  issue?: string; close: () => void; submit: (pointer: WorkflowArtifactPointer) => Promise<void>;
}) {
  const [selected, setSelected] = useState(artifacts[0]?.id ?? "");
  return <WorkbenchDialog label={title} close={close} className="wb-workflow-dialog">
    <form className="wb-form wb-workflow-form" onSubmit={async (event) => {
      event.preventDefault();
      const artifact = artifacts.find((item) => item.id === selected);
      if (artifact && !busy) await submit(artifactPointer(artifact));
    }}>
      <FormHeader title={title} copy={copy} close={close} />
      <div className="wb-form-body">
        {artifacts.length ? <div className="wb-field"><span>{copy.choose}</span>
          <MenuSelect label={copy.choose} field="artifact" value={selected} onChange={setSelected}
            options={artifacts.map((artifact) => ({ value: artifact.id, label: artifact.title, detail: `${copy.sourceRevision} ${artifact.revision}` }))} />
        </div> : <p className="wb-workflow-hint" role="status">{empty}</p>}
        {issue ? <p className="wb-error" role="alert">{issue}</p> : null}
      </div>
      <footer className="wb-form-footer"><button className="wb-btn" type="button" onClick={close}>{copy.cancel}</button>
        {artifacts.length ? <button className="wb-btn wb-btn--primary" type="submit" disabled={busy || !selected}>{title}</button> : null}</footer>
    </form>
  </WorkbenchDialog>;
}

/** A digest, shown short (12 characters) with the whole value as its tooltip. It only ever appears inside a Details disclosure. */
export function Digest({ value, length = 12 }: { value: string; length?: number }) {
  return <code className="wb-workflow-hash" title={value}>{value.slice(0, length)}</code>;
}

// r3-missions: the project rules and lifecycle hooks workers will carry, as approved.
function WorkflowPolicyView({ copy, policy }: { copy: WorkflowCopy; policy: WorkflowPolicy }) {
  const count = (template: string, n: number) => template.replace("{n}", String(n));
  return <section className="wb-workflow-policy" aria-label={copy.workerPolicy}>
    <h5>{copy.workerPolicy}</h5>
    <p className="wb-workflow-meta">{copy.workerPolicyHelp}</p>
    <h6 title={policy.rules.digest}>{count(copy.workerPolicyRules, policy.rules.count)}</h6>
    {policy.rules.sources.length ? <ul>{policy.rules.sources.map((rule) => <li key={rule.source} title={"sha256 " + rule.sha256}>
      <code>{rule.source}</code> · {rule.standard}</li>)}</ul> : <p className="wb-workflow-meta">{copy.workerPolicyNoRules}</p>}
    <h6 title={policy.hooks.digest}>{count(copy.workerPolicyHooks, policy.hooks.count)}</h6>
    {policy.hooks.hooks.length ? <ul>{policy.hooks.hooks.map((hook) => <li key={hook.revision} title={hook.revision}>
      {hook.label} · <code>{hook.event}{hook.tool ? " · " + hook.tool : ""}</code></li>)}</ul> : <p className="wb-workflow-meta">{copy.workerPolicyNoHooks}</p>}
  </section>;
}

export function WorkflowReviewDialog({ copy, workflow, busy, issue, close, approve }: {
  copy: WorkflowCopy; workflow: Workflow; busy: boolean; issue?: string; close: () => void; approve: () => void;
}) {
  const levelName = (level: string) => (copy.levels as Record<string, string>)[level] ?? level;
  return <WorkbenchDialog label={copy.approve} close={close} className="wb-workflow-dialog">
    <div className="wb-form wb-workflow-form">
      <FormHeader title={workflow.title} copy={copy} close={close} />
      <div className="wb-form-body">
        <p className="wb-workflow-meta">{copy.approvalHelp}</p>
        {workflow.origin.kind === "plan" ? <p className="wb-workflow-meta">{copy.modules} · {workflow.tasks.length}</p> : null}
        {workflow.tasks.map((step) => <details key={step.key} className="wb-disclosure wb-workflow-review-step" data-task-key={step.key}>
          <summary>{step.title} · {copy[step.role]} · {levelName(step.model.thinkingLevel)}{step.component ? " · " + copy.ownCheckout : ""}</summary>
          <div className="wb-workflow-review-body">
            <p>{step.text}</p>
            {step.dependsOn.length ? <><h5>{copy.depends}</h5><p>{step.dependsOn.join(", ")}</p></> : null}
            {step.fileScope.length ? <><h5>{copy.impact}</h5>
              <code>{(step.writeScope?.map(({ path, kind }) => kind === "directory" ? path + "/" : path) ?? step.fileScope).join("\n")}</code></> : null}
            {step.verification?.length ? <><h5>{copy.checks}</h5><ul className="wb-workflow-checks">
              {step.verification.map((check, index) => <li key={index}>{check}</li>)}</ul></> : null}
            {step.commands?.length ? <><h5>{copy.commands}</h5><ul className="wb-workflow-commands">
              {step.commands.map((command) => <li key={command}><code>{command}</code></li>)}</ul></> : null}
            <h5>{copy.model}</h5><p>{step.model.modelId}</p>
          </div>
        </details>)}
        {workflow.policy ? <WorkflowPolicyView copy={copy} policy={workflow.policy} /> : null}
        <details className="wb-disclosure wb-workflow-fingerprint">
          <summary>{copy.details}</summary>
          <p className="wb-workflow-meta">{copy.fingerprint} <Digest value={workflow.contentHash} /></p>
          {workflow.origin.kind === "plan" ? <p className="wb-workflow-meta">{copy.sourceRevision} {workflow.origin.artifact.revision} <Digest value={workflow.origin.artifact.contentHash} /></p> : null}
        </details>
        {issue ? <p className="wb-error" role="alert">{issue}</p> : null}
      </div>
      <footer className="wb-form-footer"><button className="wb-btn" type="button" onClick={close}>{copy.cancel}</button>
        <button className="wb-btn wb-btn--primary" type="button" disabled={busy} onClick={approve}>{copy.reviewed}</button></footer>
    </div>
  </WorkbenchDialog>;
}
