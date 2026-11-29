import assert from "node:assert/strict";
import test from "node:test";
import { buildDiffRows } from "../src/reviewRows.ts";
import {
  arrangeWorkbenchSessions,
  DEFAULT_WORKBENCH_LAYOUT,
  matchWorkbenchSessionNodes,
  matchesWorkbenchQuery,
  organizeWorkbenchToolRuns,
  parseWorkbenchLayout,
  restoreWorkbenchPanel,
  setWorkbenchInspector,
  toggleWorkbenchNavigation,
  workbenchLayoutKey,
  workbenchTurnLabel,
} from "../src/workbenchState.ts";

test("workbench dimensions persist per normalized Windows workspace", () => {
  const stored = new Map();
  stored.set(workbenchLayoutKey("C:\\Projects\\North"), JSON.stringify({
    navigation: false, inspector: "details", navigationWidth: 273, inspectorWidth: 356,
    inspectorSide: "start", density: "compact", closed: ["navigation"],
  }));
  const loaded = parseWorkbenchLayout(stored.get(workbenchLayoutKey("c:/projects/north/")));
  assert.equal(loaded.navigationWidth, 273);
  assert.equal(loaded.inspectorWidth, 356);
  assert.equal(loaded.inspector, "details");
  assert.equal(loaded.inspectorSide, "start");
  assert.equal(loaded.density, "compact");
  assert.equal(loaded.navigation, false);
  assert.equal(parseWorkbenchLayout(stored.get(workbenchLayoutKey("c:/projects/south"))), DEFAULT_WORKBENCH_LAYOUT);
});

test("workbench restores the most recently hidden pane with its saved inspector view and widths", () => {
  let layout = { ...DEFAULT_WORKBENCH_LAYOUT, navigationWidth: 285, inspectorWidth: 315 };
  layout = setWorkbenchInspector(layout, "details");
  layout = toggleWorkbenchNavigation(layout);
  layout = setWorkbenchInspector(layout, null);
  assert.deepEqual(layout.closed, ["navigation", "details"]);
  layout = restoreWorkbenchPanel(layout);
  assert.equal(layout.inspector, "details");
  assert.equal(layout.navigation, false);
  assert.equal(layout.inspectorWidth, 315);
  layout = restoreWorkbenchPanel(layout);
  assert.equal(layout.navigation, true);
  assert.equal(layout.navigationWidth, 285);
  assert.deepEqual(layout.closed, []);
});

test("renderer ignores malformed or out-of-bounds saved workspace layout data", () => {
  assert.equal(parseWorkbenchLayout("{invalid"), DEFAULT_WORKBENCH_LAYOUT);
  const layout = parseWorkbenchLayout(JSON.stringify({
    navigationWidth: 53200, inspectorWidth: -80, inspector: "invalid", closed: ["details", "invalid"],
  }));
  assert.equal(layout.navigationWidth, 400);
  assert.equal(layout.inspectorWidth, 224);
  assert.equal(layout.inspector, null, "an unknown saved pane leaves the inspector closed");
  assert.deepEqual(layout.closed, ["details"]);
});

test("session navigation keeps eligible forks under their parents and pinned sessions at the top", () => {
  const session = (id, updatedAt, extras = {}) => ({
    id, path: `${id}.jsonl`, title: id, cwd: "project", updatedAt, pinned: false, archived: false, ...extras,
  });
  const rows = [
    session("child", 50, { parentSessionId: "parent" }),
    session("unrelated", 40),
    session("parent", 30),
    session("pinned", 20, { pinned: true, parentSessionId: "unrelated" }),
    session("orphan", 10, { parentSessionId: "missing" }),
  ];
  assert.deepEqual(arrangeWorkbenchSessions(rows).map(({ session, depth }) => [session.id, depth]), [
    ["pinned", 0], ["unrelated", 0], ["parent", 0], ["child", 1], ["orphan", 0],
  ]);
  assert.equal(matchesWorkbenchQuery("cache project", "Fix cache", "C:/project"), true);
  assert.equal(matchesWorkbenchQuery("token worktree", "Fix cache", "C:/project"), false);
});

test("fork buttons map imported messages only to the active Pi entry path", () => {
  const root = { role: "user", content: "Inspect project", timestamp: 1000 };
  const active = { role: "assistant", content: "Current branch", timestamp: 2000 };
  const draft = { role: "assistant", content: "Optimistic draft", timestamp: 2000, local: true };
  const unrelated = { role: "user", content: "Unrelated", timestamp: 3000 };
  const nodes = [
    { id: "root", parentId: null, role: "user", messageTimestamp: 1000 },
    { id: "other-branch", parentId: "root", role: "assistant", messageTimestamp: 2000 },
    { id: "active-branch", parentId: "root", role: "assistant", messageTimestamp: 2000 },
  ];
  const matches = matchWorkbenchSessionNodes([root, active, draft, unrelated], { leafId: "active-branch", nodes });
  assert.deepEqual([...matches.entries()], [[active, "active-branch"], [root, "root"]]);
  assert.equal(workbenchTurnLabel({ content: [{ type: "image" }] }, "Attachment"), "Attachment");
});

test("tool groups retain exact historical outputs and deduplicate actual streamed calls by ID", () => {
  const firstUser = { role: "user", content: "Review" };
  const firstCalls = { role: "assistant", content: [
    { type: "toolCall", id: "read-1", name: "read", arguments: { path: "a.ts" } },
    { type: "toolCall", id: "edit-1", name: "edit", arguments: { path: "a.ts" } },
  ] };
  const result = { role: "toolResult", toolCallId: "read-1", toolName: "read", content: [{ type: "text", text: "exact output" }] };
  const secondUser = { role: "user", content: "Check tests" };
  const secondCalls = { role: "assistant", content: [{ type: "toolCall", id: "shell-1", name: "powershell" }] };
  const live = [{ id: "shell-1", name: "powershell", status: "running", partial: "actual progress", startedAt: 20 }];

  const resultGroups = organizeWorkbenchToolRuns([firstUser, firstCalls, result, secondUser, secondCalls], live);
  assert.equal(resultGroups.groups.size, 2);
  assert.deepEqual(resultGroups.groups.get(firstCalls).map((entry) => [entry.id, entry.status]), [
    ["read-1", "done"], ["edit-1", "unreported"],
  ]);
  assert.equal(resultGroups.groups.get(firstCalls)[0].result, result.content);
  assert.deepEqual(resultGroups.groups.get(secondCalls), live);
  assert.deepEqual(resultGroups.detached, []);
});

test("an early live tool event is attached when a request is present and preserved otherwise", () => {
  const user = { role: "user", content: "Review" };
  const tool = { id: "inspect", name: "read", status: "running" };
  assert.deepEqual(organizeWorkbenchToolRuns([], [tool]).detached, [tool]);
  assert.deepEqual(organizeWorkbenchToolRuns([user], [tool]).groups.get(user), [tool]);
});

test("split review keeps old and new line identities through uneven edits", () => {
  const lines = [
    { kind: "context", oldLine: 12, newLine: 20, text: "function test() {" },
    { kind: "remove", oldLine: 13, text: "  old();" },
    { kind: "add", newLine: 21, text: "  next();" },
    { kind: "add", newLine: 22, text: "  more();" },
    { kind: "context", oldLine: 14, newLine: 23, text: "}" },
  ];
  const hunk = { id: "hunk", header: "@@ -12,3 +20,4 @@", lines };
  const split = buildDiffRows([hunk], true);
  assert.equal(split[0].id, "hunk");
  assert.equal(split[2].left.oldLine, 13);
  assert.equal(split[2].right.newLine, 21);
  assert.equal(split[3].left, undefined);
  assert.equal(split[3].right.newLine, 22);
  assert.equal(split[4].left.oldLine, 14);
  assert.equal(split[4].right.newLine, 23);
  assert.deepEqual(buildDiffRows([hunk], false).slice(1).map((item) => item.left), lines);
});
