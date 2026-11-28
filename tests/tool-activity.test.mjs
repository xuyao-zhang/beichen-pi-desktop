import assert from "node:assert/strict";
import test from "node:test";
import {
  classifyToolRun,
  describeToolSummary,
  formatToolDuration,
  summarizeToolRuns,
  toolRunDetail,
} from "../src/toolActivitySummary.ts";
import { organizeWorkbenchToolRuns } from "../src/workbenchState.ts";

const run = (id, name, args, extra = {}) => ({ id, name, args, status: "done", ...extra });

test("30 reads, 10 greps, a test run and an edit aggregate into one summary with exact counts", () => {
  const runs = [
    ...Array.from({ length: 30 }, (_, index) => run(`r${index}`, "read", { path: `src/m${index}.ts` }, { startedAt: 1000 + index, endedAt: 1001 + index })),
    ...Array.from({ length: 10 }, (_, index) => run(`g${index}`, "grep", { pattern: `value${index}`, path: "src" }, { startedAt: 1100, endedAt: 1200 })),
    run("t", "bash", { command: "npm test -- --runInBand" }, { startedAt: 1300, endedAt: 4300 }),
    run("e", "edit", { path: "src/m0.ts", oldText: "a", newText: "b" }, { startedAt: 4400, endedAt: 4410 }),
  ];
  const summary = summarizeToolRuns(runs);
  assert.equal(summary.total, 42);
  assert.deepEqual(summary.counts, [
    { kind: "read", count: 30 }, { kind: "search", count: 10 }, { kind: "test", count: 1 }, { kind: "edit", count: 1 },
  ]);
  assert.equal(summary.counts.reduce((sum, entry) => sum + entry.count, 0), runs.length, "counts add up to the actual calls");
  assert.equal(summary.durationMs, 3410);
  assert.equal(summary.status, "idle");
  assert.equal(describeToolSummary("en", "Tool activity", summary), "Tool activity: Read 30, Searched 10, Tests 1, Edits 1");
  assert.equal(describeToolSummary("zh", "工具活动", summary), "工具活动：读取 30，检索 10，测试 1，编辑 1");
});

test("test commands are recognized across ecosystems without swallowing ordinary commands", () => {
  const tests = ["npm test", "npm run test:unit", "pnpm test --filter web", "node --test tests/a.test.mjs", "npx vitest run",
    "python -m pytest -q", "cargo test --workspace", "go test ./...", "dotnet test", "./gradlew test", "Invoke-Pester ./tests",
    "cd app && yarn test"];
  for (const command of tests) assert.equal(classifyToolRun(run("x", "bash", { command })), "test", command);
  const commands = ["npm run build", "git status", "node scripts/latest.mjs", "echo testing", "Get-ChildItem tests", "npm install"];
  for (const command of commands) assert.equal(classifyToolRun(run("x", "powershell", { command })), "command", command);
  assert.equal(classifyToolRun(run("x", "ls", { path: "." })), "list");
  assert.equal(classifyToolRun(run("x", "find", { pattern: "*.ts" })), "search");
  assert.equal(classifyToolRun(run("x", "MultiEdit", { edits: [] })), "edit");
  assert.equal(classifyToolRun(run("x", "web_search", { query: "x" })), "web");
  assert.equal(classifyToolRun(run("x", "beichen_recall_tool_result", { offset: 0 })), "read");
  assert.equal(classifyToolRun(run("x", "mystery", {})), "other");
});

test("step details show the actual target and stay single-line", () => {
  assert.equal(toolRunDetail(run("a", "read", { path: "src/App.tsx" })), "src/App.tsx");
  assert.equal(toolRunDetail(run("b", "grep", { pattern: "useState", path: "src" })), "useState · src");
  assert.equal(toolRunDetail(run("c", "bash", { command: "npm test\n  -- --watch=false" })), "npm test -- --watch=false");
  assert.equal(toolRunDetail(run("d", "multiedit", { edits: [{ path: "a.ts" }, { path: "b.ts" }, { path: "a.ts" }] })), "a.ts, b.ts");
  const long = toolRunDetail(run("e", "bash", { command: "x".repeat(400) }), 40);
  assert.equal(long.length, 40);
  assert(long.endsWith("…"));
  assert.equal(toolRunDetail(run("f", "read", undefined)), "");
});

test("live state, failures and durations are reported from the actual runs", () => {
  const live = summarizeToolRuns([run("a", "read", { path: "x" }, { status: "running", startedAt: 1 }), run("b", "grep", {}, { status: "error" })]);
  assert.equal(live.status, "error");
  assert.equal(live.running, 1);
  assert.equal(live.failed, 1);
  assert.equal(live.durationMs, null, "no duration while a step is still running");
  assert.equal(formatToolDuration("en", 850), "850 ms");
  assert.equal(formatToolDuration("zh", 3410), "3.4 秒");
  assert.equal(formatToolDuration("en", 125_000), "2m 5s");
});

test("one assistant turn's saved tool calls keep their order and original evidence", () => {
  const calls = [{ type: "text", text: "Inspecting" }];
  const results = [];
  for (let index = 0; index < 42; index++) {
    const name = index < 30 ? "read" : index < 40 ? "grep" : index === 40 ? "bash" : "edit";
    calls.push({ type: "toolCall", id: `call-${index}`, name, arguments: { path: `p${index}` } });
    results.push({ role: "toolResult", toolCallId: `call-${index}`, toolName: name, content: [{ type: "text", text: `evidence ${index}` }], isError: false });
  }
  const user = { role: "user", content: "go" };
  const assistant = { role: "assistant", content: calls };
  const { groups, detached } = organizeWorkbenchToolRuns([user, assistant, ...results], []);
  const runs = groups.get(assistant);
  assert.equal(detached.length, 0);
  assert.equal(runs.length, 42);
  assert.deepEqual(runs.map((entry) => entry.id), calls.slice(1).map((call) => call.id));
  assert.deepEqual(runs[17].result, [{ type: "text", text: "evidence 17" }]);
  assert.equal(summarizeToolRuns(runs).counts.map(({ kind, count }) => `${kind}:${count}`).join(" "), "read:30 search:10 command:1 edit:1");
});
