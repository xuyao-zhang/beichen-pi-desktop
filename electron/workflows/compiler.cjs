"use strict";

const crypto = require("node:crypto");
const { inspectWorkspacePath, realDirectory } = require("../workspace/workspace-paths.cjs");
const { scopePath, normalizeMissionWriteScope } = require("../workspace/mission-write-scope.cjs");
const { validSelection } = require("../orchestration/mission-transport.cjs");
const { validateGraph } = require("../orchestration/mission-scheduler.cjs");
const { readGuardrails } = require("./guardrails.cjs");

const TASK_ID = /^[a-z\d][a-z\d._-]{0,95}$/i;
const ROLES = new Set(["planner", "executor", "reviewer"]);
const MAX_TASKS = 50;

function issue(name) { return new Error("workflow_" + name); }

function text(input, max, error) {
  if (typeof input !== "string" || !input.trim() || input.includes("\0") || input.length > max) throw issue(error);
  return input.trim();
}

function identifier(input, error = "identifier_invalid") {
  if (typeof input !== "string" || !TASK_ID.test(input)) throw issue(error);
  return input;
}

function hashValue(input) {
  return crypto.createHash("sha256").update(JSON.stringify(input)).digest("hex");
}

function artifactPointer(input) {
  if (!input || !Number.isSafeInteger(input.revision) || input.revision < 1 ||
      typeof input.contentHash !== "string" || !/^[a-f0-9]{64}$/.test(input.contentHash)) throw issue("artifact_invalid");
  return { id: identifier(input.id, "artifact_invalid"), revision: input.revision, contentHash: input.contentHash };
}

function configuredSelection(input) {
  if (!validSelection(input)) throw issue("model_configuration_invalid");
  return { provider: input.provider, modelId: input.modelId, thinkingLevel: input.thinkingLevel };
}

function selectedModels(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw issue("model_configuration_invalid");
  const result = {};
  for (const key of Object.keys(input)) {
    if (!ROLES.has(key)) throw issue("model_configuration_invalid");
    // An optional role the owner left unset arrives as an undefined property.
    if (input[key] === undefined) continue;
    result[key] = configuredSelection(input[key]);
  }
  return result;
}

function fileClaims(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 50) throw issue("file_claim_invalid");
  const normalized = new Map();
  for (const input of value) {
    let file;
    try { file = scopePath(input); } catch { throw issue("file_claim_invalid"); }
    normalized.set(process.platform === "win32" ? file.toLowerCase() : file, file);
  }
  return [...normalized.values()];
}

// Exact command prefixes an Executor may run in its sandbox without asking.
// They are part of the reviewed content, so they are covered by contentHash.
function reviewedCommands(value, role) {
  if (value === undefined) return [];
  if (role !== "executor" || !Array.isArray(value) || value.length > 20) throw issue("commands_invalid");
  const entries = [...new Set(value.map((item) => typeof item === "string" ? item.trim() : ""))];
  if (entries.some((item) => !item || item.length > 200 || /[\r\n\0]/.test(item))) throw issue("commands_invalid");
  return entries;
}

function normalizedStep(input, models) {
  if (!input || !ROLES.has(input.role)) throw issue("task_role_invalid");
  const key = identifier(input.key, "task_key_invalid");
  const title = text(input.title, 120, "task_title_invalid");
  const taskText = text(input.text, 32_000, "task_instructions_invalid");
  if (taskText.startsWith("/")) throw issue("task_instructions_invalid");
  if (input.dependsOn !== undefined && (!Array.isArray(input.dependsOn) || input.dependsOn.length > MAX_TASKS)) {
    throw issue("dependency_invalid");
  }
  const dependsOn = [...new Set((input.dependsOn ?? []).map((value) => identifier(value, "dependency_invalid")))];
  const fileScope = fileClaims(input.fileScope);
  if (input.role === "executor" && !fileScope.length) throw issue("executor_scope_required");
  const model = configuredSelection(input.model ?? models[input.role]);
  const commands = reviewedCommands(input.commands, input.role);
  return { key, title, role: input.role, text: taskText, dependsOn, fileScope, model,
    ...(commands.length ? { commands } : {}),
    ...(input.workspaceKey ? { workspaceKey: identifier(input.workspaceKey, "checkout_invalid") } : {}) };
}

function planText(section, overview) {
  let output = "Reviewed plan overview\n" + overview + "\n\nReviewed step\n" + section.body;
  if (section.files.length) output += "\n\nReviewed files\n" + section.files.map(({ path, line, endLine }) =>
    "- " + path + (line ? ":" + line + (endLine ? "-" + endLine : "") : "")).join("\n");
  if (section.verification.length) output += "\n\nVerification requested\n" + section.verification.map((line) => "- " + line).join("\n");
  return output;
}

function planSteps(artifact, models, overrides) {
  if (artifact.kind !== "plan" || !Array.isArray(artifact.content?.sections)) throw issue("artifact_kind_invalid");
  const selected = overrides ?? {};
  if (Object.keys(selected).some((key) => !artifact.content.sections.some((section) => section.id === key))) {
    throw issue("task_override_invalid");
  }
  return artifact.content.sections.map((section) => {
    const override = Object.hasOwn(selected, section.id) ? selected[section.id] : {};
    const role = override.role ?? "executor";
    // r3-missions: the plan section's commands become the Executor's reviewed allowlist, frozen at
    // adoption (contentHash) unless the owner overrides them; other roles run no commands.
    const commands = override.commands ?? (role === "executor" ? section.commands : undefined);
    const step = normalizedStep({
      key: section.id, title: section.title, text: planText(section, artifact.content.overview), role,
      dependsOn: section.dependsOn, fileScope: section.files.map((file) => file.path),
      model: override.model, workspaceKey: override.workspaceKey, commands,
    }, models);
    // The reviewed blueprint keeps each module's checks as structured data.
    return section.verification.length ? { ...step, verification: [...section.verification] } : step;
  });
}

function reachability(tasks) {
  const byKey = new Map(tasks.map((task) => [task.key, task]));
  const reached = new Map();
  function ancestors(key) {
    if (reached.has(key)) return reached.get(key);
    const result = new Set();
    for (const upstream of byKey.get(key).dependsOn) {
      result.add(upstream);
      for (const ancestor of ancestors(upstream)) result.add(ancestor);
    }
    reached.set(key, result);
    return result;
  }
  for (const task of tasks) ancestors(task.key);
  return { byKey, reached };
}

function sameFileArea(a, b) {
  const first = process.platform === "win32" ? a.toLowerCase() : a;
  const other = process.platform === "win32" ? b.toLowerCase() : b;
  return first === other || first.startsWith(other + "/") || other.startsWith(first + "/");
}

function checkoutValidation(tasks) {
  try { validateGraph(tasks); } catch { throw issue("dependency_invalid"); }
  const { byKey, reached } = reachability(tasks);
  const undirected = new Map(tasks.map(({ key, dependsOn }) => [key, new Set(dependsOn)]));
  for (const { key, dependsOn } of tasks) for (const parent of dependsOn) undirected.get(parent).add(key);

  const visited = new Set();
  let counter = 0;
  const assigned = new Set(tasks.map((task) => task.workspaceKey).filter(Boolean));
  for (const first of tasks) {
    if (visited.has(first.key)) continue;
    const component = [];
    const pending = [first.key];
    while (pending.length) {
      const key = pending.pop();
      if (visited.has(key)) continue;
      visited.add(key);
      component.push(byKey.get(key));
      pending.push(...undirected.get(key));
    }
    const specified = new Set(component.map((item) => item.workspaceKey).filter(Boolean));
    if (specified.size > 1) throw issue("dependency_checkout_collision");
    let checkout = [...specified][0];
    // r3-missions: steps of one component that can run side by side get their
    // own checkouts (fan-out); each starts from its prerequisites' joined
    // results. A chain, or an explicitly shared checkout, keeps one checkout.
    const parallel = !checkout && component.some((left) => component.some((right) => left !== right &&
      !reached.get(left.key).has(right.key) && !reached.get(right.key).has(left.key)));
    if (!checkout) {
      do { checkout = "checkout-" + ++counter; } while (assigned.has(checkout));
      assigned.add(checkout);
    }
    for (const item of component) {
      if (!parallel) { item.workspaceKey = checkout; continue; }
      item.workspaceKey = checkout + "." + item.key;
      if (assigned.has(item.workspaceKey)) throw issue("dependency_checkout_collision");
      item.component = checkout;
    }
  }
  const writers = tasks.filter((item) => item.role === "executor");
  for (let index = 0; index < writers.length; index++) {
    const left = writers[index];
    for (const right of writers.slice(index + 1)) {
      if (reached.get(left.key).has(right.key) || reached.get(right.key).has(left.key)) continue;
      if (left.fileScope.some((first) => right.fileScope.some((other) => sameFileArea(first, other)))) {
        throw issue("parallel_file_scope_collision");
      }
    }
  }
  return tasks;
}

async function compileWorkflow({ root, input, artifact, policy }) {
  const cwd = await realDirectory(root);
  const models = selectedModels(input?.models ?? {});
  let origin;
  let title;
  let steps;
  if (input?.source === "plan") {
    const pointer = artifactPointer(input.artifact);
    if (!artifact || artifact.id !== pointer.id || artifact.revision !== pointer.revision || artifact.contentHash !== pointer.contentHash) {
      throw issue("stale_plan_artifact");
    }
    steps = planSteps(artifact, models, input.overrides);
    origin = { kind: "plan", artifact: pointer };
    title = text(input.title ?? artifact.title, 120, "title_invalid");
  } else if (input?.source === "authored" || input?.source === "swarm") {
    if (!Array.isArray(input.tasks) || !input.tasks.length || input.tasks.length > MAX_TASKS) throw issue("task_count_invalid");
    steps = input.tasks.map((step) => normalizedStep(step, models));
    origin = { kind: input.source };
    title = text(input.title, 120, "title_invalid");
  } else {
    throw issue("source_invalid");
  }
  if (!steps.length || steps.length > MAX_TASKS) throw issue("task_count_invalid");
  const kinds = new Map();
  for (const file of new Set(steps.flatMap((step) => step.fileScope))) {
    try {
      const location = await inspectWorkspacePath(cwd, file);
      if (location.info?.nlink > 1) throw issue("file_scope_unavailable");
      kinds.set(file, "file");
    } catch {
      try {
        if (!(await inspectWorkspacePath(cwd, file, "directory")).info) throw issue("file_scope_unavailable");
        kinds.set(file, "directory");
      } catch { throw issue("file_scope_unavailable"); }
    }
  }
  for (const step of steps.filter(({ role }) => role === "executor")) {
    try { step.writeScope = normalizeMissionWriteScope(step.fileScope.map((file) => ({ path: file, kind: kinds.get(file) }))); }
    catch { throw issue("file_claim_invalid"); }
  }
  checkoutValidation(steps);
  // r3-missions: the reviewed project rules and lifecycle hooks are part of what is approved.
  const value = { cwd, title, origin, tasks: steps, guardrails: await readGuardrails(cwd), ...(policy ? { policy } : {}) };
  return { ...value, contentHash: hashValue(value) };
}

async function compilePlanner(root, input, policy) {
  const cwd = await realDirectory(root);
  const title = text(input?.title, 120, "title_invalid");
  const goal = text(input.goal, 16_384, "planner_goal_invalid");
  if (goal.startsWith("/")) throw issue("planner_goal_invalid");
  const models = selectedModels(input.models);
  if (!models.planner || !models.executor) throw issue("model_configuration_invalid");
  const instructions = [
    "Inspect this project in your read-only Planner role. Plan implementation for the owner's goal below.",
    "Publish a Plan artifact through publish_artifact as the implementation blueprint. Include an overview and one section",
    "per module with a unique id, title, body, dependsOn, files (the project-relative paths it changes, its impact), and",
    "verification (the concrete checks that prove it), and commands (the exact project-root command prefixes that run those",
    "checks, for example npm test; they become the Executor's reviewed commands). Identify file boundaries and prerequisites.",
    "Separate independent changes when safe. State concrete checks and unresolved decisions. Preserve the source checkout.",
    "",
    goal,
  ].join("\n");
  const origin = { kind: "planner", goal, models };
  const tasks = checkoutValidation([normalizedStep({ key: "plan", title: "Plan the workflow", role: "planner", text: instructions }, models)]);
  const value = { cwd, title, origin, tasks, guardrails: await readGuardrails(cwd), ...(policy ? { policy } : {}) };
  return { ...value, contentHash: hashValue(value) };
}

function commandIntent(line) {
  if (typeof line !== "string") return undefined;
  const match = /^\/(plan|run-workflow|swarm)(?:\s+|$)([\s\S]*)$/i.exec(line.trim());
  if (!match) return undefined;
  const mode = { plan: "planner", swarm: "swarm", "run-workflow": "authored" }[match[1].toLowerCase()];
  return { mode, initialText: textOrEmpty(match[2]) };
}

function textOrEmpty(value) {
  return typeof value === "string" ? value.trim().slice(0, 16_384) : "";
}

module.exports = { compileWorkflow, compilePlanner, artifactPointer, identifier, issue, hashValue, commandIntent };
