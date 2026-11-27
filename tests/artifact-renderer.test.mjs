import assert from "node:assert/strict";
import test from "node:test";
import { artifactFeedbackComments, artifactLineAnchor } from "../src/artifactState.ts";

test("artifact line anchors use exact lines, range order and revision-safe quote limits", () => {
  assert.deepEqual(artifactLineAnchor("first\n  second\nthird", 3, 2, "inspect"), {
    kind: "lines", sectionId: "inspect", startLine: 2, endLine: 3, quote: "  second\nthird",
  });
  assert.equal(artifactLineAnchor("only", 1, 2), null);
  assert.equal(artifactLineAnchor("中文".repeat(4096), 1, 1), null);
  assert.equal(artifactLineAnchor(Array(41).fill("row").join("\n"), 1, 41), null);
});

test("artifact feedback selects only open comments on the displayed current revision", () => {
  const artifact = { id: "plan", revision: 2, contentHash: "latest" };
  const comments = [
    { artifactId: "plan", id: "open", revision: 2, contentHash: "latest", state: "open" },
    { artifactId: "plan", id: "resolved", revision: 2, contentHash: "latest", state: "resolved" },
    { artifactId: "plan", id: "older", revision: 1, contentHash: "older", state: "open" },
    { artifactId: "other", id: "unrelated", revision: 2, contentHash: "latest", state: "open" },
  ];
  assert.deepEqual(artifactFeedbackComments(artifact, comments.map(({ id }) => id), comments), ["open"]);
});
