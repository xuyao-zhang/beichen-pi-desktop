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
import { TOOL_KIND_ORDER } from "../src/toolActivitySummary.ts";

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

test("round B: steps are worded as verbs, three or more of one kind fold into a row, and raw tool names never show", async () => {
  const words = await import("../src/toolActivityWords.ts");
  const reads = Array.from({ length: 30 }, (_, index) => run(`r${index}`, "read", { path: `src/m${index}.ts` }));
  const rows = words.groupToolRuns([...reads, ...Array.from({ length: 10 }, (_, index) => run(`g${index}`, "grep", { pattern: "x" })),
    run("t", "bash", { command: "npm test" }), run("e", "edit", { path: "a.ts" })]);
  assert.deepEqual(rows.map((row) => row.kind === "group" ? `${row.toolKind}:${row.runs.length}` : row.run.id), ["read:30", "search:10", "t", "e"]);
  // Two in a row stay separate rows; a different kind in between splits a run.
  const short = words.groupToolRuns([run("a", "read", {}), run("b", "read", {}), run("c", "grep", {}), run("d", "read", {}), run("e", "read", {}), run("f", "read", {})]);
  assert.deepEqual(short.map((row) => row.kind === "group" ? `${row.toolKind}:${row.runs.length}` : row.run.id), ["a", "b", "c", "read:3"]);
  for (const kind of TOOL_KIND_ORDER) {
    for (const locale of ["en", "zh"]) {
      for (const text of [words.toolVerb(locale, kind), words.toolVerb(locale, kind, true), words.toolCountPhrase(locale, kind, 3), words.toolGroupLabel(locale, kind, 3)]) {
        assert.doesNotMatch(text, /\b(grep|bash|powershell|apply_patch|multiedit)\b/i, `${locale} ${kind}: ${text}`);
        assert.match(text, locale === "en" ? /^[A-Za-z0-9 ]+$/ : /[\u4e00-\u9fff]/, `${locale} ${kind}: ${text}`);
      }
    }
  }
  assert.equal(words.toolVerb("en", "command"), "Ran command");
  assert.equal(words.toolVerb("zh", "command"), "运行命令");
  assert.equal(words.toolCountPhrase("en", "read", 1), "1 read");
  assert.equal(words.toolCountPhrase("en", "search", 10), "10 searches");
  assert.equal(words.toolCountPhrase("zh", "edit", 1), "编辑 1 次");
  assert.equal(words.toolGroupLabel("en", "read", 30), "Read 30 files");
  assert.equal(words.toolGroupLabel("zh", "read", 30), "读取 30 个文件");
  assert.equal(words.toolWorkedLabel("en", { running: 0, durationMs: 72_000 }), "Worked for 1m 12s");
  assert.equal(words.toolWorkedLabel("zh", { running: 0, durationMs: 72_000 }), "用时 1 分 12 秒");
  assert.equal(words.toolWorkedLabel("en", { running: 1, durationMs: null }), "Working");
});

test("round B: tests passed or failed, edit statistics, test results and long targets", async () => {
  const words = await import("../src/toolActivityWords.ts");
  const passed = run("t", "bash", { command: "npm test" });
  assert.equal(words.toolTestOutcome([passed, run("r", "read", {})]), "passed");
  assert.equal(words.toolTestOutcome([{ ...passed, status: "error" }]), "failed");
  assert.equal(words.toolTestOutcome([{ ...passed, status: "running" }]), "running");
  assert.equal(words.toolTestOutcome([run("r", "read", {})]), undefined);
  assert.equal(words.toolTestOutcomeLabel("en", "passed"), "tests passed");
  assert.equal(words.toolTestOutcomeLabel("zh", "passed"), "测试通过");
  assert.equal(words.toolOtherFailures([{ ...passed, status: "error" }, run("g", "grep", {}, { status: "error" })]), 1, "a failed test run is the outcome, not a second failure");
  assert.deepEqual(words.toolEditStats(run("e", "edit", { path: "a.ts", oldText: "a\nb", newText: "c" })), { added: 1, removed: 2 });
  assert.deepEqual(words.toolEditStats(run("e", "multiedit", { edits: [{ path: "a", oldText: "x", newText: "y\nz" }, { path: "b", oldText: "q", newText: "r" }] })), { added: 3, removed: 2 });
  assert.deepEqual(words.toolEditStats(run("e", "apply_patch", { patch: "*** Update File: a\n@@\n-old\n+new\n+more\n" })), { added: 2, removed: 1 });
  assert.equal(words.toolEditStats(run("r", "read", { path: "a" })), undefined);
  assert.equal(words.toolTestPassed("en", "Tests: 42 passed, 42 total"), "42 passed");
  assert.equal(words.toolTestPassed("zh", "Tests: 1,204 passed"), "1,204 通过");
  assert.equal(words.toolTestPassed("en", "all fine"), undefined);
  assert.equal(words.middleEllipsis("src/app.ts", 64), "src/app.ts");
  const path = "src/components/settings/pages/AppearancePage/ThemeGallery/ThemeTile/ThemeTilePreview.tsx";
  const shortened = words.middleEllipsis(path, 40);
  assert.equal(shortened.length, 40);
  assert(shortened.includes("…") && shortened.endsWith("ThemeTilePreview.tsx".slice(-12)) && shortened.startsWith("src/"), shortened);
});

test("round B: saved tool calls are timed from their message clocks, step by step", () => {
  const assistant = { role: "assistant", timestamp: 1_000, content: [
    { type: "toolCall", id: "a", name: "read", arguments: { path: "x" } }, { type: "toolCall", id: "b", name: "bash", arguments: { command: "ls" } },
  ] };
  const messages = [{ role: "user", content: "go", timestamp: 900 }, assistant,
    { role: "toolResult", toolCallId: "a", toolName: "read", content: "x", isError: false, timestamp: 1_400 },
    { role: "toolResult", toolCallId: "b", toolName: "bash", content: "y", isError: true, timestamp: 3_000 }];
  const { groups } = organizeWorkbenchToolRuns(messages, []);
  const runs = groups.get(assistant);
  assert.deepEqual(runs.map((entry) => [entry.id, entry.startedAt, entry.endedAt, entry.status]), [["a", 1000, 1400, "done"], ["b", 1400, 3000, "error"]]);
  assert.equal(summarizeToolRuns(runs).durationMs, 2000);
});
