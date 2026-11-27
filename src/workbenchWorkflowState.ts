import type { Workflow, WorkflowCapabilities, WorkflowCommand, WorkflowDecision, WorkflowStepInput } from "../electron/workflows/contracts";

export const workflowDecision = ({ id, revision, contentHash }: Workflow): WorkflowDecision => ({ id, revision, contentHash });

export function workflowEntry(intent?: WorkflowCommand): "authored" | "planner" {
  return !intent || intent.mode === "authored" ? "authored" : "planner";
}

export function workflowActions(workflow: Workflow, capabilities: WorkflowCapabilities) {
  const state = workflow.state;
  const planner = workflow.origin.kind === "planner";
  return {
    review: state === "draft",
    start: state === "approved" && (!planner || capabilities.plannerArtifacts),
    recover: state === "starting",
    cancel: ["draft", "approved", "starting", "active", "awaiting_input"].includes(state),
    retry: state === "failed",
    resume: state === "failed" && capabilities.resume && Boolean(workflow.activeAttemptId),
    guardrail: state === "paused_for_decision",
    adopt: state === "succeeded" && planner && capabilities.plannerArtifacts,
  };
}

export function readyAuthoredWorkflow(title: string, tasks: WorkflowStepInput[]) {
  if (!title.trim() || !tasks.length || tasks.some(({ key, title, text, model, role, fileScope }) =>
    !key.trim() || !title.trim() || !text.trim() || !model || role === "executor" && !fileScope?.length)) return false;
  const graph = new Map(tasks.map(({ key, dependsOn }) => [key.trim(), dependsOn ?? []]));
  if (graph.size !== tasks.length) return false;
  const resolved = new Set<string>();
  const checking = new Set<string>();
  function visit(key: string): boolean {
    if (resolved.has(key)) return true;
    const dependencies = graph.get(key);
    if (!dependencies || checking.has(key)) return false;
    checking.add(key);
    if (!dependencies.every(visit)) return false;
    checking.delete(key);
    resolved.add(key);
    return true;
  }
  return [...graph.keys()].every(visit);
}
