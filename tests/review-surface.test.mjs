import assert from "node:assert/strict";
import test from "node:test";
import { fillReviewText, reviewText } from "../src/reviewCopy.ts";
import { isStaleReview, reviewFailure } from "../src/reviewErrors.ts";
import { buildDiffRows } from "../src/reviewRows.ts";
import { codeReviewCopy, codeReviewIssue } from "../src/workbenchCodeReviewCopy.ts";

const placeholders = (value) => [...String(value).matchAll(/\{(\w+)\}/g)].map((match) => match[1]).toSorted();

test("every Diff review and Code Review string exists in Chinese and English with the same placeholders", () => {
  for (const [en, zh] of [[reviewText("en"), reviewText("zh")], [codeReviewCopy("en"), codeReviewCopy("zh")]]) {
    const flatten = (copy) => Object.entries(copy).flatMap(([key, value]) => typeof value === "string" ? [[key, value]]
      : Object.entries(value).map(([inner, text]) => [key + "." + inner, text]));
    const english = new Map(flatten(en));
    const chinese = new Map(flatten(zh));
    assert.deepEqual([...chinese.keys()].toSorted(), [...english.keys()].toSorted());
    for (const [key, text] of english) {
      assert(text.trim(), key);
      assert(chinese.get(key).trim(), key);
      assert.deepEqual(placeholders(chinese.get(key)), placeholders(text), key);
    }
  }
  assert.equal(fillReviewText(reviewText("zh").hunkPosition, { i: 2, n: 5 }), "第 2 个改动块，共 5 个");
  assert.equal(fillReviewText("{a} and {missing}", { a: 1 }), "1 and {missing}");
});

test("service refusals become bilingual review copy and stale revisions are recognized", () => {
  const en = reviewText("en");
  const zh = reviewText("zh");
  const remote = (message) => new Error(`Error invoking remote method 'workbench:review-discard': Error: ${message}`);
  assert.equal(reviewFailure(en, remote("This diff changed. Refresh before discarding changes.")), en.staleDiff);
  assert.equal(reviewFailure(zh, remote("This hunk no longer matches the current diff.")), zh.staleDiff);
  assert.equal(reviewFailure(zh, remote("Wait for the current run to finish before changing files or the Git index.")), zh.waitRun);
  assert.equal(reviewFailure(zh, remote("Turn off Ignore whitespace before discarding changes.")), zh.noWhitespaceDiscard);
  assert.equal(reviewFailure(zh, remote("Workspace review requires an active full Code session.")), zh.scopeUnavailable);
  assert.equal(reviewFailure(zh, remote("工作区正在保存或恢复文件，请稍候")), "工作区正在保存或恢复文件，请稍候");
  assert.equal(reviewFailure(en, undefined), en.unavailableAction);
  assert.equal(isStaleReview(remote("This diff changed. Select the comment line again.")), true);
  assert.equal(isStaleReview(remote("Wait for the workspace to finish switching.")), false);
  const copy = codeReviewCopy("zh");
  assert.equal(codeReviewIssue(copy, new Error("Error invoking remote method 'code-review:start': Error: code_review_source_changed")), copy.issues.source_changed);
  assert.equal(codeReviewIssue(copy, new Error("unexpected")), copy.failure);
});

test("split rows pair removals with additions and keep context on both sides", () => {
  const hunks = [{ id: "h1", header: "@@ -1,4 +1,5 @@", lines: [
    { kind: "context", text: "a", oldLine: 1, newLine: 1 },
    { kind: "remove", text: "b", oldLine: 2 },
    { kind: "remove", text: "c", oldLine: 3 },
    { kind: "add", text: "B", newLine: 2 },
    { kind: "add", text: "C", newLine: 3 },
    { kind: "add", text: "D", newLine: 4 },
    { kind: "context", text: "e", oldLine: 4, newLine: 5 },
  ] }];
  const unified = buildDiffRows(hunks, false);
  const split = buildDiffRows(hunks, true);
  assert.equal(unified.length, 8);
  assert.equal(split.length, 6);
  assert.deepEqual(split.slice(1).map((row) => [row.left?.text, row.right?.text]), [["a", "a"], ["b", "B"], ["c", "C"], [undefined, "D"], ["e", "e"]]);
  assert.equal(new Set(split.map((row) => row.id)).size, split.length);
});

test("round B: the staged scope is Unstaged / Staged, never Worktree, and the Changes menu copy exists in both languages", () => {
  const en = reviewText("en");
  const zh = reviewText("zh");
  assert.deepEqual([en.unstaged, en.staged], ["Unstaged", "Staged"]);
  assert.deepEqual([zh.unstaged, zh.staged], ["未暂存", "已暂存"]);
  for (const key of ["stageAll", "unstageAll", "wrapLines", "scrollLines", "longLines", "layoutHeading", "more", "sideLabel"]) {
    assert.ok(en[key] && zh[key], key);
    assert.doesNotMatch(en[key], /[\u4e00-\u9fff]/, key);
  }
  for (const value of Object.values(en)) assert.doesNotMatch(String(value), /Worktree/, "no Worktree label in the English copy: " + value);
  assert.equal(en.stageAll, "Stage all");
  assert.equal(zh.stageAll, "全部暂存");
});
