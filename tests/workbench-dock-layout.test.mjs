import assert from "node:assert/strict";
import test from "node:test";
import { dockDropSlot } from "../src/workbench-dock/dockDrop.ts";
import { activateDockPane, dockGroup, dockNode, dockPane, groupForPane, hideDockPane, initialDockLayout,
  moveDockPaneToGroup, resizeDockSplit, restoreDockPane, toggleDockMaximized } from "../src/workbench-dock/dockLayout.ts";
import { validateDockLayout } from "../src/workbench-dock/dockPersistence.ts";
import { dockFrame, paneDropPlacement } from "../src/workbench-dock/dockGeometry.ts";

function workspace() {
  return initialDockLayout({
    kind: "split", id: "root", axis: "inline", ratio: .24,
    first: dockGroup("navigation-group", ["navigation"]),
    second: { kind: "split", id: "editor-split", axis: "block", ratio: .62,
      first: dockGroup("editor-group", ["editor", "terminal"]), second: dockGroup("browser-group", ["browser"]) },
  });
}

test("the dock tree moves a supplied pane between nested splits and tabs without duplicates", () => {
  let layout = workspace();
  layout = dockPane(layout, "browser", "terminal", "before-tab");
  assert.deepEqual(groupForPane(layout.tree, "terminal").panes, ["editor", "browser", "terminal"]);
  assert.equal(groupForPane(layout.tree, "browser").active, "browser");
  assert.equal(dockNode(layout.tree, "editor-split"), undefined);
  layout = dockPane(layout, "terminal", "navigation", "bottom");
  assert.equal(layout.tree.first.kind, "split");
  assert.equal(layout.tree.first.axis, "block");
  assert.deepEqual(layout.tree.first.first.panes, ["navigation"]);
  assert.deepEqual(layout.tree.first.second.panes, ["terminal"]);
  assert.deepEqual(layout.tree.second.panes, ["editor", "browser"]);
  assert.equal(dockPane(layout, "terminal", "unavailable", "left"), layout);
});

test("a closed tab keeps its exact group index, scroll and focus on reopen", () => {
  const snapshot = { scroll: [{ key: "terminal-output", top: 412.25, left: -4 }], focus: "terminal-input" };
  const layout = workspace();
  const hidden = hideDockPane(layout, "terminal", "closed", snapshot);
  assert.equal(groupForPane(hidden.tree, "terminal"), undefined);
  const stored = validateDockLayout(JSON.parse(JSON.stringify(hidden)), ["navigation", "editor", "terminal", "browser"]);
  const reopened = restoreDockPane(stored, "closed");
  assert.deepEqual(reopened.entry.snapshot, snapshot);
  assert.deepEqual(groupForPane(reopened.layout.tree, "terminal").panes, ["editor", "terminal"]);
  assert.equal(groupForPane(reopened.layout.tree, "terminal").active, "terminal");
  assert.equal(reopened.layout.closed.length, 0);
});

test("a removed split returns at its original sibling and ratio after other groups change", () => {
  let layout = hideDockPane(workspace(), "navigation", "closed");
  assert.equal(layout.tree.id, "editor-split");
  layout = resizeDockSplit(layout, "editor-split", .73);
  const first = restoreDockPane(layout, "closed").layout;
  assert.equal(first.tree.id, "root");
  assert.equal(first.tree.ratio, .24);
  assert.equal(first.tree.second.ratio, .73);
  assert.equal(first.tree.first.panes[0], "navigation");
  const hidden = hideDockPane(first, "browser", "minimized", { scroll: [], focus: "address" });
  const unminimized = restoreDockPane(hidden, "minimized", "browser");
  assert.equal(unminimized.layout.tree.second.ratio, .73);
  assert.equal(unminimized.entry.snapshot.focus, "address");
});

test("maximize and reselect preserve all split structure and remember the current tab", () => {
  const one = toggleDockMaximized(workspace(), "terminal");
  assert.equal(one.maximized, "terminal");
  assert.equal(groupForPane(one.tree, "terminal").active, "terminal");
  const two = activateDockPane(one, "editor");
  assert.equal(two.maximized, "editor");
  const normal = toggleDockMaximized(two, "editor");
  assert.equal(normal.maximized, undefined);
  assert.deepEqual(normal.tree, workspace().tree);
});

test("persisted scope data ignores duplicate, unavailable and malformed panes or snapshot fields", () => {
  const raw = workspace();
  raw.tree.first.panes.push("browser");
  raw.tree.first.active = "missing";
  raw.tree.ratio = Infinity;
  raw.closed = [
    { paneId: "old-pane", placement: { groupId: "old", index: 0 } },
    { paneId: "terminal", placement: { groupId: "editor-group", index: 1 }, snapshot: { scroll: [] } },
  ];
  raw.minimized = [
    { paneId: "review", placement: { groupId: "missing-group", index: -4 }, snapshot: {
      scroll: [{ key: "x", top: 40, left: 2 }, { key: "x", top: 99, left: 1 }, { key: "#", top: 0, left: NaN }], focus: "private path" } },
  ];
  const normalized = validateDockLayout(raw, ["navigation", "editor", "browser", "terminal", "review"]);
  assert.equal(normalized.tree.ratio, .5);
  assert.equal(normalized.tree.first.active, "navigation");
  assert.equal(normalized.closed.length, 0);
  assert.deepEqual(normalized.minimized[0].snapshot, { scroll: [{ key: "x", top: 40, left: 2 }] });
  assert.equal(normalized.minimized[0].placement.index, 0);
});

test("nested split rectangles respect available length and child minimums", () => {
  const sizes = new Map([["navigation", { width: 192, height: 100 }]]);
  const frame = dockFrame(workspace(), { width: 680, height: 480 }, sizes);
  const [nav, editor, browser] = frame.groups;
  assert.equal(nav.bounds.width, 192);
  assert.equal(editor.bounds.left, 198);
  assert.equal(editor.bounds.height + browser.bounds.height + 6, 480);
  assert.equal(browser.bounds.left + browser.bounds.width, 680);
  assert.equal(frame.dividers[0].minimum, 192 / 674);
  assert.equal(paneDropPlacement(browser.bounds, browser.bounds.left + 2, browser.bounds.top + browser.bounds.height / 2), "left");
  assert.equal(paneDropPlacement(browser.bounds, browser.bounds.left + browser.bounds.width / 2, browser.bounds.top + 2), "top");
  assert.equal(dockFrame(toggleDockMaximized(workspace(), "editor"), { width: 680, height: 480 }, sizes).groups[0].bounds.width, 680);
});

test("dragging a tab right inside its own group lands where the marker was", () => {
  const order = (position, moving) => {
    const layout = initialDockLayout(dockGroup("g", ["A", "B", "C"]));
    const group = dockNode(layout.tree, "g");
    // The tabs on screen still include the dragged one, so the position is counted over all three.
    const moved = moveDockPaneToGroup(layout, moving, "g", dockDropSlot(group.panes, group.panes, position));
    return dockNode(moved.tree, "g").panes.join("");
  };
  assert.equal(order(2, "A"), "BAC", "A dropped between B and C");
  assert.equal(order(1, "A"), "ABC", "A dropped before B is not a move");
  assert.equal(order(3, "A"), "BCA", "A dropped after C");
  assert.equal(order(0, "C"), "CAB", "dragging left still works");
  assert.equal(order(1, "C"), "ACB");
  assert.equal(dockDropSlot(["A", "B"], ["B"], 1), 2, "past the visible tabs lands after the last one");
});
