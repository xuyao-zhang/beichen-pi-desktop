import assert from "node:assert/strict";
import test from "node:test";
import {
  dockGroup, dockPane, dockPaneAtEdge, dockPaneIds, ensureDockPanes, groupForPane, hideDockPane, initialDockLayout,
  moveDockPaneToGroup, resizeDockSplit, revealDockPane,
} from "../src/workbench-dock/dockLayout.ts";
import { dockFrame, measureDock } from "../src/workbench-dock/dockGeometry.ts";
import { dockView, dockViewLayout, visibleDockPanes } from "../src/workbench-dock/dockView.ts";
import { closeInspectorDockPane, defaultInspectorDock, minimizeInspectorDockPane, parseInspectorDock } from "../src/workbench-dock/inspectorDock.ts";
import { dockText } from "../src/workbench-dock/dockCopy.ts";
import {
  DEFAULT_WORKBENCH_LAYOUT, parseWorkbenchLayout, restoreWorkbenchPanel, setWorkbenchInspector, workbenchInspectorDock,
} from "../src/workbenchState.ts";

const panes = ["overview", "details", "files", "changes", "browser", "terminal"];

function arranged() {
  // overview+details | files over terminal, with browser in the files group
  return initialDockLayout({
    kind: "split", id: "root", axis: "inline", ratio: .4,
    first: dockGroup("left", ["overview", "details"]),
    second: { kind: "split", id: "right", axis: "block", ratio: .6,
      first: dockGroup("top", ["files", "browser"], "files"), second: dockGroup("bottom", ["terminal"]) },
  });
}

test("panes introduced after a layout was saved join the first group without resetting it", () => {
  const saved = arranged();
  const grown = ensureDockPanes(saved, [...panes, "changes", "artifacts"]);
  assert.deepEqual(grown.tree.first.panes, ["overview", "details", "changes", "artifacts"]);
  assert.equal(grown.tree.second, saved.tree.second, "unrelated groups keep identity");
  assert.equal(ensureDockPanes(grown, panes), grown);
  const empty = ensureDockPanes(initialDockLayout(null), ["overview"]);
  assert.deepEqual(empty.tree, dockGroup("dock-primary", ["overview"]));
  // A pane already waiting in the tray or the closed history is not duplicated.
  const closed = ensureDockPanes(hideDockPane(saved, "terminal", "closed"), panes);
  assert.equal(dockPaneIds(closed.tree).includes("terminal"), false);
  assert(dockPaneIds(closed.tree).includes("changes"));
  assert.equal(closed.closed[0].paneId, "terminal");
});

test("revealing a closed or minimized pane returns it to its group index and hands back the saved snapshot", () => {
  const snapshot = { scroll: [{ key: "editor-lines", top: 640, left: 0 }], focus: "editor-input" };
  const closed = hideDockPane(arranged(), "browser", "closed", snapshot);
  const shown = revealDockPane(closed, "browser");
  assert.deepEqual(shown.entry.snapshot, snapshot);
  assert.deepEqual(groupForPane(shown.layout.tree, "browser").panes, ["files", "browser"]);
  assert.equal(groupForPane(shown.layout.tree, "browser").active, "browser");
  assert.equal(shown.layout.closed.length, 0);
  const tray = hideDockPane(arranged(), "terminal", "minimized", { scroll: [] });
  assert.equal(tray.tree.second.kind, "group", "the emptied split collapses into its sibling");
  const back = revealDockPane(tray, "terminal").layout;
  assert.equal(back.tree.second.kind, "split");
  assert.equal(back.tree.second.ratio, .6, "the original split ratio comes back");
  assert.deepEqual(back.tree.second.second.panes, ["terminal"]);
  assert.equal(revealDockPane(back, "details").layout.tree.first.active, "details");
  assert.equal(revealDockPane(back, "../escape").layout, back);
});

test("tab moves reorder within a group, combine across groups and dock along an outer edge", () => {
  let layout = arranged();
  layout = moveDockPaneToGroup(layout, "browser", "top", 0);
  assert.deepEqual(groupForPane(layout.tree, "files").panes, ["browser", "files"]);
  assert.equal(moveDockPaneToGroup(layout, "browser", "top", 0), layout, "a no-op move keeps identity");
  layout = moveDockPaneToGroup(layout, "details", "bottom", 1);
  assert.deepEqual(groupForPane(layout.tree, "terminal").panes, ["terminal", "details"]);
  assert.equal(groupForPane(layout.tree, "terminal").active, "details");
  layout = moveDockPaneToGroup(layout, "overview", "bottom", 0);
  assert.equal(layout.tree.kind, "split");
  assert.equal(layout.tree.id, "right", "an emptied group leaves the tree");
  const edged = dockPaneAtEdge(layout, "files", "left");
  assert.equal(edged.tree.axis, "inline");
  assert.deepEqual(edged.tree.first.panes, ["files"]);
  assert(Math.abs(edged.tree.ratio - 1 / 3) < 1e-9);
  assert.equal(dockPaneAtEdge(initialDockLayout(dockGroup("only", ["files"])), "files", "right").tree.panes[0], "files");
});

test("the view hides unavailable panes without editing the saved tree and keeps maximize to one group", () => {
  const layout = arranged();
  const available = (pane) => pane !== "terminal" && pane !== "details";
  const view = dockView(layout.tree, available);
  assert.equal(view.kind, "split");
  assert.equal(view.second.kind, "group", "the unavailable bottom group disappears from the view");
  assert.deepEqual(view.first.panes, ["overview"]);
  assert.deepEqual(layout.tree.first.panes, ["overview", "details"], "the saved tree is untouched");
  assert.deepEqual([...visibleDockPanes(layout, () => true)].sort(), ["files", "overview", "terminal"]);
  assert.deepEqual([...visibleDockPanes(layout, () => true, "browser")], ["files"], "maximize fills the group's current tab");
  assert.deepEqual([...visibleDockPanes(layout, () => true, "terminal")], ["terminal"]);
  assert.equal(dockViewLayout(layout, available, "terminal").maximized, undefined, "an unavailable pane cannot fill the dock");
  const frame = dockFrame(dockViewLayout(layout, () => true, "browser"), { width: 900, height: 600 }, new Map());
  assert.equal(frame.groups.length, 1);
  assert.deepEqual(frame.groups[0].bounds, { left: 0, top: 0, width: 900, height: 600 });
  assert.equal(frame.dividers.length, 0);
});

test("minimum sizes include tab rails and gaps so a side-by-side split can ask for room", () => {
  const sizes = new Map([["files", { width: 260, height: 120 }], ["terminal", { width: 240, height: 140 }]]);
  const size = measureDock(arranged().tree, sizes);
  // left group 140 (default) + gap 6 + right column max(260, 240); right column stacks rail+content twice.
  assert.equal(size.width, 140 + 6 + 260);
  assert.equal(size.height, (120 + 42) + 6 + (140 + 42));
  const resized = resizeDockSplit(arranged(), "root", 7);
  assert.equal(resized.tree.ratio, .98);
});

test("closing records the dock position and the shared closed history; minimizing stays out of it", () => {
  const state = { inspector: "files", closed: ["navigation"], dock: arranged() };
  const snapshot = { scroll: [{ key: "pane", top: 300, left: 0 }] };
  const closed = closeInspectorDockPane(state, "files", snapshot);
  assert.deepEqual(closed.closed, ["navigation", "files"]);
  assert.equal(closed.inspector, "browser", "focus moves to the neighbouring tab in the same group");
  assert.deepEqual(closed.dock.closed[0].snapshot, snapshot);
  assert.equal(closeInspectorDockPane(closed, "files", snapshot), closed, "a closed pane cannot close twice");
  const minimized = minimizeInspectorDockPane(closed, "terminal", { scroll: [] });
  assert.deepEqual(minimized.closed, closed.closed);
  assert.equal(minimized.dock.minimized[0].paneId, "terminal");
  // Focus skips panes that the session does not offer.
  const skipped = closeInspectorDockPane({ ...state, inspector: "terminal" }, "terminal", undefined, (pane) => pane !== "files" && pane !== "browser");
  assert.equal(skipped.inspector, "overview");
  // Closing the last offered pane leaves no inspector tab, so the inspector hides until it is reopened.
  const only = { inspector: "files", closed: [], dock: initialDockLayout(dockGroup("g", ["files"])) };
  assert.equal(closeInspectorDockPane(only, "files", undefined).inspector, null);
});

test("saved inspector arrangements restore after restart, drop transient maximize and adopt new tabs", () => {
  const dock = { ...hideDockPane(arranged(), "details", "closed", { scroll: [{ key: "p0.1", top: 88, left: 0 }] }), maximized: "files" };
  const saved = JSON.stringify({ ...DEFAULT_WORKBENCH_LAYOUT, inspector: "files", inspectorWidth: 640, closed: ["details"], dock });
  const restored = parseWorkbenchLayout(saved);
  assert.equal(restored.inspector, "files");
  assert.equal(restored.inspectorWidth, 640);
  assert.equal(restored.dock.maximized, undefined);
  assert.equal(restored.dock.tree.ratio, .4);
  assert.equal(restored.dock.tree.second.ratio, .6);
  assert.deepEqual(restored.dock.closed[0].snapshot.scroll, [{ key: "p0.1", top: 88, left: 0 }]);
  assert.equal(JSON.stringify(parseWorkbenchLayout(JSON.stringify(restored))), JSON.stringify(restored), "a restored layout round-trips identically");
  const all = dockPaneIds(restored.dock.tree);
  for (const tab of ["changes", "documents", "index", "rules", "ecosystem", "archives", "rewind", "browser-verification", "operator", "web", "artifacts", "side-chat", "worktrees"]) {
    assert(all.includes(tab), tab + " joins the saved arrangement");
  }
  assert(!all.includes("details"), "a closed tab stays closed after restart");
  const reopened = restoreWorkbenchPanel(restored);
  assert.equal(reopened.inspector, "details");
  assert.deepEqual(groupForPane(reopened.dock.tree, "details").panes.slice(0, 2), ["overview", "details"], "it returns at its saved tab index");
  // A saved inspector that is no longer docked hands focus to a docked panel.
  const stray = parseWorkbenchLayout(JSON.stringify({ ...DEFAULT_WORKBENCH_LAYOUT, inspector: "details", dock }));
  assert.equal(stray.inspector, "overview");
  // Malformed arrangements fall back to the default single group.
  const broken = parseWorkbenchLayout(JSON.stringify({ ...DEFAULT_WORKBENCH_LAYOUT, dock: { version: 9, tree: "x" } }));
  assert.equal(broken.dock.tree.kind, "group");
  assert.equal(broken.dock.tree.panes[0], "overview");
});

test("workbench tab selection reveals panes from the dock tray or closed history", () => {
  let layout = { ...DEFAULT_WORKBENCH_LAYOUT, inspector: "files", dock: arranged() };
  layout = { ...layout, ...closeInspectorDockPane({ ...layout, dock: workbenchInspectorDock(layout) }, "files", { scroll: [{ key: "pane", top: 64, left: 0 }] }) };
  assert.equal(layout.inspector, "browser");
  layout = setWorkbenchInspector(layout, "terminal");
  assert.deepEqual(layout.closed, ["files"]);
  layout = restoreWorkbenchPanel(layout);
  assert.equal(layout.inspector, "files");
  assert.deepEqual(groupForPane(layout.dock.tree, "files").panes, ["files", "browser"]);
  assert.equal(layout.dock.closed.length, 0);
  // Without a saved arrangement the default group follows the selected tab.
  const plain = setWorkbenchInspector(DEFAULT_WORKBENCH_LAYOUT, "details");
  assert.equal(plain.dock, undefined);
  assert.equal(workbenchInspectorDock(plain).tree.active, "details");
  assert.equal(workbenchInspectorDock(plain), workbenchInspectorDock({ ...plain }), "the default arrangement is memoized");
});

test("dock copy is complete and parallel in Chinese and English", () => {
  const en = dockText("en");
  const zh = dockText("zh");
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort());
  for (const [key, value] of Object.entries(en)) {
    const other = zh[key];
    const sample = typeof value === "function" ? value("X", "left") : value;
    const translated = typeof other === "function" ? other("X", "left") : other;
    assert(sample && translated && sample !== translated, key);
    if (typeof value === "function") assert(translated.includes("X"), key);
  }
  assert.match(zh.dropSplit("终端", "bottom"), /终端.*下方/);
  assert.match(en.empty, /Ctrl\+Shift\+T/);
  assert.match(zh.empty, /Ctrl\+Shift\+T/);
});

test("the default inspector group keeps every known tab once and a parse never duplicates panes", () => {
  const dock = defaultInspectorDock(panes, "files");
  assert.equal(dock.tree.active, "files");
  const duplicate = parseInspectorDock({ version: 1, tree: { kind: "split", id: "s", axis: "inline", ratio: .5,
    first: dockGroup("a", ["files", "files", "terminal"]), second: dockGroup("b", ["terminal", "overview"]) }, minimized: [], closed: [] }, panes, "overview");
  const ids = dockPaneIds(duplicate.tree);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(ids.sort(), [...panes].sort());
  assert.equal(dockPane(duplicate, "files", "files", "left"), duplicate);
});
