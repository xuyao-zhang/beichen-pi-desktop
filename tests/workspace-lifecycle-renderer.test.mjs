import assert from "node:assert/strict";
import test from "node:test";
import { checkoutActions, selectedSnapshot } from "../src/workspaceLifecycleTypes.ts";

const clean = {
  exists: true, registered: true, branchMatches: true, clean: true, merged: false, targetRef: "refs/heads/main",
};

test("only authoritative clean Worktrees expose local preview and integration actions", () => {
  assert.deepEqual(checkoutActions(clean, null, []), { preview: true, merge: true, collect: false });
  for (const status of [null, { ...clean, clean: false }, { ...clean, locked: true }, { ...clean, branchMatches: false }]) {
    assert.deepEqual(checkoutActions(status, null, []), { preview: false, merge: false, collect: false });
  }
  assert.deepEqual(checkoutActions({ ...clean, targetRef: null }, null, []), { preview: true, merge: false, collect: false });
});

test("clean collection requires land verification and no live preview or integration receipt", () => {
  const merged = { ...clean, merged: true };
  assert.equal(checkoutActions(merged, { phase: "active" }, []).collect, false);
  for (const phase of ["preparing", "conflicts", "ready"]) assert.equal(checkoutActions(merged, null, [{ phase }]).collect, false);
  assert.equal(checkoutActions(merged, null, [{ phase: "applied" }]).collect, true);
});

test("snapshot choice submits only checked files from the current Git plan", () => {
  const plan = { untrackedPaths: ["a.txt", "nested/新文件.txt", "b.txt"] };
  const selected = selectedSnapshot(plan, ["nested/新文件.txt", "removed.txt", "nested/新文件.txt"]);
  assert.deepEqual(selected, { untrackedPaths: ["nested/新文件.txt"] });
  assert.deepEqual(selectedSnapshot(plan, []), { untrackedPaths: [] });
});
