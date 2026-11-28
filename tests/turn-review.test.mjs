import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { diffImages } = require("../electron/workspace/line-diff.cjs");
const { WorkspaceCheckpoints } = require("../electron/workspace/checkpoints.cjs");
const { createTurnReview } = require("../electron/workspace/turn-review.cjs");

async function tempRoot(t, prefix) {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), prefix));
  t.after(async () => {
    const resolved = path.resolve(root);
    assert(resolved.startsWith(path.resolve(await fs.realpath(os.tmpdir())) + path.sep) && path.basename(resolved).startsWith(prefix));
    await fs.rm(resolved, { recursive: true, force: true });
  });
  return root;
}

/** Applies Diff hunks to an old image, the way `git apply` would, and returns the new image. */
function apply(oldText, hunks) {
  const NL = String.fromCharCode(10);
  const old = oldText.length ? oldText.split(NL) : [];
  if (oldText.endsWith(NL)) old.pop();
  const oldEol = oldText.endsWith(NL);
  // Each output line remembers whether it ends the file without a newline.
  const out = [];
  let cursor = 0;
  const copy = () => { out.push({ text: old[cursor], noEol: cursor === old.length - 1 && !oldEol }); cursor += 1; };
  for (const hunk of hunks) {
    const first = hunk.lines.find((line) => line.oldLine !== undefined)?.oldLine;
    const start = first === undefined ? Number(/^@@ -([0-9]+)/.exec(hunk.header)[1]) : first - 1;
    while (cursor < start) copy();
    for (let index = 0; index < hunk.lines.length; index += 1) {
      const line = hunk.lines[index];
      const noEol = hunk.lines[index + 1]?.kind === "note";
      if (line.kind === "context") { assert.equal(old[cursor], line.text); cursor += 1; out.push({ text: line.text, noEol }); }
      else if (line.kind === "remove") { assert.equal(old[cursor], line.text); cursor += 1; }
      else if (line.kind === "add") out.push({ text: line.text, noEol });
    }
  }
  while (cursor < old.length) copy();
  return out.map((line) => line.text + (line.noEol ? "" : NL)).join("");
}

function random(seed) {
  let value = seed;
  return () => (value = (value * 1103515245 + 12345) % 2147483648) / 2147483648;
}

test("the line diff is exact, minimal and agrees with Git's own numstat", async (t) => {
  const root = await tempRoot(t, "beichen-line-diff-");
  const next = random(7);
  const words = ["alpha", "beta", "gamma", "delta", "", "return x;", "}", "{"];
  for (let round = 0; round < 60; round += 1) {
    const base = Array.from({ length: Math.floor(next() * 40) }, () => words[Math.floor(next() * words.length)]);
    const edited = base.flatMap((line) => {
      const roll = next();
      if (roll < 0.12) return [];
      if (roll < 0.24) return [line, words[Math.floor(next() * words.length)]];
      if (roll < 0.32) return [words[Math.floor(next() * words.length)]];
      return [line];
    });
    const before = base.length ? base.join("\n") + (next() < 0.8 ? "\n" : "") : "";
    const after = edited.length ? edited.join("\n") + (next() < 0.8 ? "\n" : "") : "";
    const result = diffImages(Buffer.from(before), Buffer.from(after));
    assert.equal(result.binary, false);
    assert.equal(apply(before, result.hunks), after, `round ${round}`);
    await fs.writeFile(path.join(root, "a.txt"), before);
    await fs.writeFile(path.join(root, "b.txt"), after);
    let numstat = "";
    try {
      numstat = execFileSync("git", ["diff", "--no-index", "--no-ext-diff", "--no-textconv", "--numstat", "a.txt", "b.txt"], { cwd: root, encoding: "utf8", windowsHide: true,
        env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" } });
    } catch (error) { numstat = error.stdout; }
    const [added = "0", removed = "0"] = numstat.trim() ? numstat.trim().split(/\s+/) : [];
    assert.deepEqual([result.added, result.removed], [Number(added), Number(removed)], `round ${round} numstat`);
  }
  assert.equal(diffImages(Buffer.from("a\0b"), Buffer.from("a")).binary, true);
  const header = diffImages(Buffer.from(""), Buffer.from("one\ntwo\n")).hunks[0].header;
  assert.equal(header, "@@ -0,0 +1,2 @@");
});

test("a pathological edit distance still yields an exact diff", () => {
  const before = Array.from({ length: 6000 }, (_, index) => "left " + index).join("\n") + "\n";
  const after = Array.from({ length: 6000 }, (_, index) => "right " + index).join("\n") + "\n";
  const result = diffImages(Buffer.from(before), Buffer.from(after));
  assert.deepEqual([result.added, result.removed], [6000, 6000]);
  assert.equal(result.truncated, false);
  assert.equal(apply(before, result.hunks), after);
});

test("this turn is exactly the delta between the turn's checkpoints and stays stable after later edits", async (t) => {
  const root = await tempRoot(t, "beichen-turn-review-");
  const cwd = path.join(root, "project");
  const state = path.join(root, "state");
  await fs.mkdir(path.join(cwd, "src"), { recursive: true });
  await fs.writeFile(path.join(cwd, "src", "app.ts"), "export const ready = true;\nexport const count = 1;\n");
  await fs.writeFile(path.join(cwd, "README.md"), "Fixture\n");
  await fs.writeFile(path.join(cwd, "old.txt"), "remove me\n");
  const checkpoints = new WorkspaceCheckpoints({ stateDir: state });
  const review = createTurnReview({ checkpoints });
  const scope = { cwd, sessionId: "session-1" };
  assert.equal((await review.changes(scope)).state, "none");

  // An earlier turn that the latest turn must not include.
  await checkpoints.capture({ ...scope, reason: "prompt", label: "first message" });
  await fs.writeFile(path.join(cwd, "README.md"), "Fixture\nEarlier turn\n");
  await checkpoints.capture({ ...scope, reason: "turn_end", label: "" });

  await checkpoints.capture({ ...scope, reason: "prompt", label: "Export the feature flag" });
  await fs.writeFile(path.join(cwd, "src", "app.ts"), "export const ready = true;\nexport const count = 2;\nexport const feature = true;\n");
  await fs.writeFile(path.join(cwd, "src", "new.ts"), "export const fresh = 1;\n");
  await fs.rm(path.join(cwd, "old.txt"));
  const live = await review.changes(scope);
  assert.equal(live.state, "live");
  assert.equal(live.turn.label, "Export the feature flag");
  await checkpoints.capture({ ...scope, reason: "turn_end", label: "" });
  const sealed = await review.changes(scope);
  assert.equal(sealed.state, "sealed");
  assert.deepEqual(sealed.entries.map(({ path: file, action, added, removed }) => [file, action, added, removed]), [
    ["old.txt", "delete", 0, 1], ["src/app.ts", "update", 2, 1], ["src/new.ts", "add", 1, 0],
  ]);
  assert.deepEqual(sealed.totals, { files: 3, added: 3, removed: 2, binary: 0, uncounted: 0 });
  assert.equal(live.revision === sealed.revision, false, "sealing pins the after side");

  const diff = await review.diff(scope, { path: "src/app.ts" });
  assert.equal(diff.scope, "turn");
  assert.equal(diff.canUpdateIndex || diff.canDiscard || diff.canStageHunks, false, "a turn view never changes files");
  assert.equal(apply("export const ready = true;\nexport const count = 1;\n", diff.hunks), await fs.readFile(path.join(cwd, "src", "app.ts"), "utf8"));

  // Later edits (by the user or another turn's tools) leave the sealed turn untouched.
  await fs.writeFile(path.join(cwd, "src", "app.ts"), "user edit after the turn\n");
  await fs.writeFile(path.join(cwd, "README.md"), "changed later\n");
  const again = await review.changes(scope);
  assert.deepEqual(again, sealed);
  const diffAgain = await review.diff(scope, { path: "src/app.ts" });
  assert.deepEqual(diffAgain, diff);
  assert.deepEqual(await review.diff(scope, { path: "src/app.ts", knownRevision: diff.revision }),
    { scope: "turn", path: "src/app.ts", staged: false, ignoreWhitespace: false, revision: diff.revision, unchanged: true });
  const untouched = await review.diff(scope, { path: "README.md" });
  assert.deepEqual([untouched.action, untouched.hunks.length], ["none", 0]);

  // A new message starts a new turn that is live until Pi settles.
  await checkpoints.capture({ ...scope, reason: "prompt", label: "Next" });
  const next = await review.changes(scope);
  assert.deepEqual([next.state, next.entries.length], ["live", 0]);
  // The seal is not a Rewind target.
  assert.equal((await checkpoints.list(scope)).some((entry) => entry.reason === "turn_end"), false);
  // Another session in the same folder has its own turns.
  assert.equal((await review.changes({ cwd, sessionId: "session-2" })).state, "none");
});
