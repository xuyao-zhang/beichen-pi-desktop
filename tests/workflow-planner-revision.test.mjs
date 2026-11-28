import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { openNativeArtifactStore } from "../electron/artifacts/native.cjs";
import { createWorkspaceBridge } from "../electron/workbench/workspace-bridge.cjs";
import { createMissionService } from "../electron/orchestration/mission-ipc.cjs";
import { WorkflowService } from "../electron/workflows/runtime.cjs";
import { createWorkflowMissionAdapter } from "../electron/workflows/mission-adapter.cjs";
import { createWorkflowWorkspaceBridge } from "../electron/workflows/resume.cjs";

// O10/O14: a real read-only Planner Pi worker publishes a plan, the owner
// comments on three lines, Request revision resumes the Planner's own saved
// session with those comments, the Planner publishes revision 2 of the same
// artifact citing the request, the comments are marked as addressed, and only
// the latest revision can be adopted (new contentHash). A loopback model only.
const require = createRequire(import.meta.url);
const { startScriptedProvider } = require("./fixtures/scripted-provider.cjs");
const run = promisify(execFile);
const source = fileURLToPath(new URL("..", import.meta.url));
const MiB = 1024 * 1024;
const models = {
  planner: { provider: "revision-fixture", modelId: "planner-fixture", thinkingLevel: "high" },
  executor: { provider: "revision-fixture", modelId: "executor-fixture", thinkingLevel: "low" },
};

async function git(cwd, ...args) {
  return (await run("git", ["-C", cwd, ...args], { windowsHide: true,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" } })).stdout.trimEnd();
}

async function until(read, label, timeout = 45_000) {
  const end = Date.now() + timeout;
  do {
    const value = await read();
    if (value) return value;
    await delay(40);
  } while (Date.now() < end);
  assert.fail("Timed out waiting for " + label);
}

function envelopeOf(text) {
  const match = /^Artifact feedback ([0-9a-f-]{36}) \(([0-9a-f-]{36})\)\n[^\n]*\n([\s\S]+)$/.exec(text ?? "");
  return match ? { requestId: match[1], body: JSON.parse(match[3]) } : undefined;
}

const section = (id, title, body, files, dependsOn = []) => ({ id, title, body, files: files.map((file) => ({ path: file })),
  verification: [title + " is covered"], dependsOn });

test("Request revision resumes the read-only Planner session and revision 2 answers the line comments", { timeout: 120_000 }, async (t) => {
  const temporary = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(temporary, "beichen-planner-revision-"));
  const repo = path.join(root, "repo");
  const app = path.join(root, "app");
  const state = path.join(app, "workspace");
  const agentDir = path.join(root, "agent");
  await Promise.all([path.join(repo, "src"), app, agentDir].map((folder) => fs.mkdir(folder, { recursive: true })));
  await git(repo, "init", "-b", "main");
  await git(repo, "config", "core.autocrlf", "false");
  await fs.writeFile(path.join(repo, "src", "parser.ts"), "export const parse = (value: string) => value;\n");
  await fs.writeFile(path.join(repo, "src", "cli.ts"), "export const cli = true;\n");
  await git(repo, "add", "--", ".");
  await git(repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "baseline");

  const holds = [];
  const provider = await startScriptedProvider({ defaultScript: "planner-rev", scripts: { "planner-rev": (info) => {
    const feedback = envelopeOf(info.lastUser);
    if (!feedback) {
      if (info.stepInTurn > 0) return { text: "Plan published for review." };
      return { tool: { id: "call-plan-1", name: "publish_artifact", arguments: { kind: "plan", title: "Parser blueprint", content: {
        overview: "Harden the parser.\nKeep the CLI stable.\nShip with tests.",
        sections: [section("parser", "Parser", "Trim the input.\nReject empty values.\nReturn the parsed value.", ["src/parser.ts"]),
          section("cli", "CLI", "Call the parser.", ["src/cli.ts"], ["parser"])] } } } };
    }
    if (info.stepInTurn > 0) return { text: "Revision 2 answers every comment." };
    const { artifactId, revision, comments } = feedback.body;
    // A revision that only replies, and one the owner stops while it runs.
    if (comments.some(({ body }) => body.includes("[[reply-only]]"))) return { text: "No change is needed for that comment." };
    if (comments.some(({ body }) => body.includes("[[hold]]"))) return new Promise((resolve) => { holds.push(() => resolve({ text: "late" })); });
    return { tool: { id: "call-plan-2", name: "publish_artifact", arguments: { id: artifactId, baseRevision: revision,
      sourceRequestId: feedback.requestId, kind: "plan", title: "Parser blueprint", content: {
        overview: "Harden the parser.\nKeep the CLI stable.\nShip with tests.",
        sections: [section("parser", "Parser", "Trim the input.\nReject empty values with a typed error.\nReturn the parsed value.\n" +
          comments.map(({ body }) => "Answered: " + body).join("\n"), ["src/parser.ts"]),
        section("cli", "CLI", "Call the parser.", ["src/cli.ts"], ["parser"])] } } } };
  } } });
  const closes = [() => provider.close()];
  t.after(async () => {
    for (const close of closes.reverse()) await close();
    const resolved = await fs.realpath(root);
    assert.equal(path.dirname(resolved), temporary);
    await fs.rm(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  await fs.writeFile(path.join(agentDir, "models.json"), JSON.stringify({ providers: { "revision-fixture": {
    baseUrl: provider.url, api: "openai-completions", apiKey: "loopback-fixture",
    models: ["planner-fixture", "executor-fixture"].map((id) => ({ id, name: id, input: ["text"], reasoning: true,
      contextWindow: 32_768, maxTokens: 4096, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } })),
  } } }));
  await fs.writeFile(path.join(agentDir, "settings.json"), JSON.stringify({ retry: { enabled: false } }));
  const registry = await ModelRuntime.create({ authPath: path.join(agentDir, "auth.json"), modelsPath: path.join(agentDir, "models.json"), allowModelNetwork: false });
  const artifactPath = path.join(app, "artifacts.sqlite");
  const artifacts = openNativeArtifactStore(artifactPath, state);
  closes.push(() => artifacts.close());
  const worker = {
    resolveNodeRuntime: () => process.execPath,
    resolvePiCli: () => path.join(path.dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))), "bundle", "cli.js"),
    resolveScopeExtension: () => path.join(source, "resources", "pi-extensions", "mission-scope.ts"),
    resolveWorkspaceExtension: () => path.join(source, "resources", "pi-extensions", "workbench-tools.ts"),
    resolveArtifactExtension: () => path.join(source, "resources", "pi-extensions", "artifacts.ts"),
    resolveArtifactDatabase: () => artifactPath,
    workspaceStateDirectory: () => state,
    sessionDirectory: (task) => path.join(app, "mission-sessions", task.id),
    childEnvironment: () => ({ ...process.env, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1" }),
    offline: true,
  };
  const databasePath = path.join(app, "missions.sqlite");
  const workflowPath = path.join(app, "workflows.sqlite");
  const errors = [];
  const missions = createMissionService({ databasePath, worker,
    workspace: createWorkflowWorkspaceBridge({ workspace: createWorkspaceBridge(state), databasePath: workflowPath, isCheckoutBusy: async () => false }),
    artifacts: { list: (scope) => artifacts.list(scope), read: (scope, id, revision) => artifacts.read(scope, id, revision),
      confirm: (scope, input) => artifacts.confirmDelivery(scope, input) },
    resolveConfiguredModel: async (_record, model) => registry.getModel(model.provider, model.modelId),
    readSelectedState: async () => assert.fail("Planner steps name their models"),
    schedulerOptions: { pollMs: 25, reserveBytes: 0, memoryBudgetBytes: 16_384 * MiB, freeMemory: () => 16_384 * MiB, onError: (error) => errors.push(error) },
  });
  closes.push(() => missions.close());
  const record = { config: { cwd: repo, surface: "codex", routeTier: "full" } };
  const service = new WorkflowService({ databasePath: workflowPath, artifactStore: artifacts,
    missionAdapter: createWorkflowMissionAdapter({ databasePath, missions, plannerArtifacts: true, resume: true }),
    scopeForRecord: async () => ({ root: await fs.realpath(repo), sessionId: "main-session" }) });
  closes.push(() => service.close());
  const decision = (workflow) => ({ revision: workflow.revision, contentHash: workflow.contentHash });
  const settledDetails = (id, label) => until(async () => {
    const details = await service.details(record, id);
    return details.workflow.state === "succeeded" && details;
  }, label);

  // 1. A real Planner worker publishes revision 1 and stops.
  const planner = await service.createPlanner(record, { title: "Parser planner", goal: "Plan the parser hardening. [[script:planner-rev]]", models });
  await service.start(record, planner.id, decision(await service.approve(record, planner.id, decision(planner))));
  const first = await settledDetails(planner.id, "the Planner's first plan");
  const plannerTask = first.mission.tasks[0].task;
  const { artifacts: [listed] } = await service.plannerReview(record, planner.id, {});
  const review1 = await service.plannerReview(record, planner.id, { artifactId: listed.id });
  assert.equal(review1.artifact.revision, 1);
  assert.equal(review1.revising, false);
  const rev1 = review1.artifact;
  const identity = { artifactId: rev1.id, revision: 1, contentHash: rev1.contentHash };
  const lines = rev1.content.sections[0].body.split("\n");
  const comments = [];
  for (const [line, body] of [[1, "Say which whitespace is trimmed."], [2, "Use a typed error for empty input."], [3, "Name the return type."]]) {
    comments.push(await service.plannerComment(record, planner.id, { ...identity, body,
      anchor: { kind: "lines", sectionId: "parser", startLine: line, endLine: line, quote: lines[line - 1] } }));
  }
  await assert.rejects(service.plannerComment(record, planner.id, { ...identity, body: "Stale",
    anchor: { kind: "lines", sectionId: "parser", startLine: 1, endLine: 1, quote: "not the text" } }), /workflow_artifact_comment_rejected/);

  // 2. Request revision resumes the same Planner task and session, read-only.
  const before = provider.requests.length;
  const revising = await service.requestRevision(record, planner.id, { artifact: { id: rev1.id, revision: 1, contentHash: rev1.contentHash },
    commentIds: comments.map(({ id }) => id) });
  assert.equal(revising.state, "active");
  await assert.rejects(service.requestRevision(record, planner.id, { artifact: { id: rev1.id, revision: 1, contentHash: rev1.contentHash },
    commentIds: [comments[0].id] }), /workflow_revision_unavailable/);
  const second = await settledDetails(planner.id, "the Planner's revision");
  assert.deepEqual(errors.map(String), []);
  const revisedTask = second.mission.tasks[0].task;
  assert.equal(revisedTask.id, plannerTask.id);
  assert.equal(revisedTask.sessionId, plannerTask.sessionId, "the revision continued the Planner's own saved session");
  assert.equal(revisedTask.state, "completed");
  const revisionRequests = provider.requests.slice(before);
  const prompted = revisionRequests.find((request) => envelopeOf(request.lastUser));
  assert.ok(prompted, "the revision prompt reached the model");
  assert.match(prompted.firstUser, /Inspect this project in your read-only Planner role/, "the resumed session kept the Planner's history");
  assert.deepEqual(envelopeOf(prompted.lastUser).body.comments.map(({ anchor }) => anchor.quote), lines);
  assert.ok(!prompted.tools.includes("apply_patch") && !prompted.tools.includes("beichen_powershell"), "the resumed Planner stays read-only");
  assert.ok(prompted.tools.includes("publish_artifact"));
  assert.equal(prompted.reasoningEffort, "high");

  // 3. Revision 2 cites the request; its comments are addressed; revisions compare.
  const review2 = await service.plannerReview(record, planner.id, { artifactId: rev1.id });
  const rev2 = review2.artifact;
  assert.equal(rev2.revision, 2);
  assert.notEqual(rev2.contentHash, rev1.contentHash);
  const [feedback] = review2.feedback;
  assert.equal(rev2.sourceRequestId, feedback.id);
  assert.equal(feedback.state, "delivered");
  assert.deepEqual(review2.comments.map(({ state, addressedRevision }) => [state, addressedRevision]), [["open", 2], ["open", 2], ["open", 2]]);
  assert.match(rev2.content.sections[0].body, /typed error/);
  assert.equal((await service.plannerReview(record, planner.id, { artifactId: rev1.id, revision: 1 })).artifact.contentHash, rev1.contentHash);
  const events = await missions.events(record, { missionId: first.mission.id });
  assert.deepEqual(events.filter(({ kind }) => ["started", "revision_requested"].includes(kind)).map(({ kind }) => kind),
    ["started", "revision_requested", "started"]);
  assert.ok(second.events.some(({ kind, detail }) => kind === "revision_requested" && detail.comments === 3 && detail.baseRevision === 1));

  // 4. Only the latest revision can be adopted; it carries the new contentHash.
  await assert.rejects(service.adoptPlan(record, planner.id, { artifact: { id: rev1.id, revision: 1, contentHash: rev1.contentHash } }), /stale_plan_artifact/);
  const adopted = await service.adoptPlan(record, planner.id, { artifact: { id: rev2.id, revision: 2, contentHash: rev2.contentHash } });
  assert.deepEqual(adopted.origin.artifact, { id: rev2.id, revision: 2, contentHash: rev2.contentHash });
  assert.match(adopted.tasks.find(({ key }) => key === "parser").text, /typed error/);

  // 5. A revision that only replies: Pi's message_start receipt still confirms delivery; the plan stays at revision 2.
  const reply = await service.plannerComment(record, planner.id, { artifactId: rev2.id, revision: 2, contentHash: rev2.contentHash,
    body: "Is the CLI step needed? [[reply-only]]", anchor: { kind: "section", sectionId: "cli" } });
  await service.requestRevision(record, planner.id, { artifact: { id: rev2.id, revision: 2, contentHash: rev2.contentHash }, commentIds: [reply.id] });
  await settledDetails(planner.id, "the reply-only revision");
  const review3 = await service.plannerReview(record, planner.id, { artifactId: rev1.id });
  assert.equal(review3.artifact.revision, 2);
  assert.equal(review3.feedback.at(-1).state, "delivered", "the worker's message_start confirmed the delivery");

  // 6. Stop during a revision stops only that run: the Planner task stays completed and revision 2 stays adoptable.
  const held = await service.plannerComment(record, planner.id, { artifactId: rev2.id, revision: 2, contentHash: rev2.contentHash,
    body: "Rewrite everything. [[hold]]", anchor: { kind: "section", sectionId: "parser" } });
  await service.requestRevision(record, planner.id, { artifact: { id: rev2.id, revision: 2, contentHash: rev2.contentHash }, commentIds: [held.id] });
  await until(() => holds.length, "the held revision to reach the model");
  assert.equal((await service.plannerReview(record, planner.id, {})).revising, true);
  await service.cancel(record, planner.id);
  const stopped = await settledDetails(planner.id, "the stopped revision to settle");
  holds.forEach((release) => release());
  assert.equal(stopped.mission.tasks[0].task.state, "completed");
  assert.equal(stopped.mission.tasks[0].task.reason, "revision-cancelled");
  assert.equal((await service.plannerArtifacts(record, planner.id))[0].revision, 2);
  for (const comment of comments) {
    const resolved = await service.plannerResolveComment(record, planner.id, { artifactId: rev2.id, id: comment.id, revision: 2,
      contentHash: rev2.contentHash, expectedVersion: 1, resolution: "Answered in revision 2" });
    assert.equal(resolved.state, "resolved");
  }
});
