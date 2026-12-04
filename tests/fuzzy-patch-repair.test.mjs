import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import toolRepair from "../electron/workbench/tool-arg-repair.cjs";
import patchFormat from "../electron/workspace/patch-format.cjs";
import applyPatchMod from "../electron/workspace/apply-patch.cjs";
import multiEditMod from "../electron/workspace/multi-edit.cjs";
import hashlineMod from "../electron/workspace/hashline.cjs";
import { repairToolArguments as repairToolArgsTs } from "../resources/pi-extensions/local-tool-arg-normalizer.ts";
import { createLoopBreaker } from "../resources/pi-extensions/local-reliability-guard.ts";

const { repairToolArguments } = toolRepair;
const { applyPatch, previewPatch } = applyPatchMod;
const { applyMultiEdit, previewMultiEdit } = multiEditMod;
const { computeLineHash, formatHashlines, parseHashlineAnchor, resolveHashlineAnchor, applyHashlineEdits } = hashlineMod;

const sha256 = (data) => createHash("sha256").update(data).digest("hex");

async function fixture(t) {
  const temp = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(temp, "beichen-w4-fuzzy-"));
  const cwd = path.join(root, "project");
  const stateDir = path.join(root, "state");
  await Promise.all([fs.mkdir(cwd), fs.mkdir(stateDir)]);
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return { cwd, stateDir };
}

test("4-stage tool-arg repair strips <think>, unwraps fences/Hermes XML, repairs JSON, coerces scalars, and maps aliases", () => {
  const schema = {
    type: "object",
    required: ["path"],
    additionalProperties: false,
    properties: {
      path: { type: "string", minLength: 1 },
      offset: { type: "integer", minimum: 0 },
      limit: { type: "integer", minimum: 1, maximum: 500 },
    },
  };

  // Unclosed <think> + Markdown fence + single quotes + trailing comma + alias + scalar coercion
  const raw = `<think>I should read the file first
\`\`\`json
{
  // read config
  'file_path': 'src/index.ts',
  offset: "10",
  "limit": "80",
}
\`\`\``;

  const res = repairToolArguments(raw, { toolName: "read", schema });
  assert.equal(res.ok, true);
  assert.equal(res.repaired, true);
  assert.deepEqual(res.args, { path: "src/index.ts", offset: 10, limit: 80 });
  assert.ok(res.stages.includes("strip-think-prefix"));
  assert.ok(res.stages.includes("extract-wrapper"));
  assert.ok(res.stages.includes("repair-json"));
  assert.ok(res.stages.includes("schema-coerce-alias"));

  // Hermes XML wrapper with unescaped newline inside JSON string (tested in TS normalizer too)
  const hermes = `<tool_call>{"name":"write","arguments":{"file_path":"src/hello.txt","content":"line1\nline2",}}</tool_call>`;
  const tsRes = repairToolArgsTs(hermes, {
    toolName: "write",
    schema: {
      type: "object",
      required: ["path", "content"],
      additionalProperties: false,
      properties: { path: { type: "string" }, content: { type: "string" } },
    },
  });
  assert.equal(tsRes.ok, true);
  assert.deepEqual(tsRes.args, { path: "src/hello.txt", content: "line1\nline2" });
});

test("tool-arg repair NEVER bypasses path traversal, protected dirs, or schema validation", () => {
  const schema = {
    type: "object",
    required: ["path"],
    additionalProperties: false,
    properties: {
      path: { type: "string", minLength: 1 },
      limit: { type: "integer", minimum: 1 },
    },
  };

  for (const unsafePath of ["../secrets.txt", ".git/config", ".ssh/id_rsa", "foo.txt:ads", "bad\0name.txt"]) {
    const res = repairToolArguments({ file_path: unsafePath }, { toolName: "read", schema });
    assert.equal(res.ok, false, `must reject unsafe path ${unsafePath}`);
    assert.equal(res.args, null);
  }

  // Invalid integer coercion ("12.5" is not an integer) and unknown extra key must still fail
  const badCoerce = repairToolArguments({ path: "src/a.ts", limit: "12.5" }, { toolName: "read", schema });
  assert.equal(badCoerce.ok, false);
  const badExtra = repairToolArguments({ path: "src/a.ts", unexpectedKey: true }, { toolName: "read", schema });
  assert.equal(badExtra.ok, false);
});

test("5-pass fuzzy multi_edit aligns Windows CRLF/LF, strips accidental fence, handles unique fuzzy-ws & fuzzy-indent, and fails closed on ambiguity (VETO-4)", async (t) => {
  const f = await fixture(t);
  const crlfFile = path.join(f.cwd, "win.ts");
  await fs.writeFile(crlfFile, "function greet() {\r\n  const x = 1;  \r\n  return x;\r\n}\r\n");

  // Pass 2: LF oldText/newText on CRLF file -> preserves \r\n and tags fuzzy-eol
  const previewEol = await previewMultiEdit({
    cwd: f.cwd,
    input: { files: [{ path: "win.ts", edits: [{ oldText: "function greet() {\n  const x = 1;  \n  return x;", newText: "function greet() {\n  const x = 2;\n  return x;" }] }] },
  });
  assert.equal(previewEol.matchMode, "fuzzy-eol");
  assert.ok(previewEol.fuzzyTags.includes("fuzzy-eol"));
  assert.equal(previewEol.preimages[0].sha, sha256(await fs.readFile(crlfFile)));

  const appliedEol = await applyMultiEdit({
    cwd: f.cwd,
    stateDir: f.stateDir,
    input: { files: [{ path: "win.ts", edits: [{ oldText: "function greet() {\n  const x = 1;  \n  return x;", newText: "function greet() {\n  const x = 2;\n  return x;" }] }] },
  });
  assert.equal(appliedEol.matchMode, "fuzzy-eol");
  assert.equal(await fs.readFile(crlfFile, "utf8"), "function greet() {\r\n  const x = 2;\r\n  return x;\r\n}\r\n");

  // Pass 3: trailing-whitespace tolerant unique match -> tags fuzzy-ws
  await fs.writeFile(crlfFile, "const a = 1;   \r\nconst b = 2;\r\n");
  const wsRes = await applyMultiEdit({
    cwd: f.cwd,
    stateDir: f.stateDir,
    input: { files: [{ path: "win.ts", edits: [{ oldText: "const a = 1;\nconst b = 2;", newText: "const a = 10;\nconst b = 2;" }] }] },
  });
  assert.equal(wsRes.matchMode, "fuzzy-ws");
  assert.equal(await fs.readFile(crlfFile, "utf8"), "const a = 10;\r\nconst b = 2;\r\n");

  // Pass 4: uniform indentation-delta unique match -> tags fuzzy-indent and preserves indent
  await fs.writeFile(crlfFile, "if (ok) {\r\n    const val = 1;\r\n    return val;\r\n}\r\n");
  const indentRes = await applyMultiEdit({
    cwd: f.cwd,
    stateDir: f.stateDir,
    input: { files: [{ path: "win.ts", edits: [{ oldText: "const val = 1;\nreturn val;", newText: "const val = 42;\nreturn val;" }] }] },
  });
  assert.equal(indentRes.matchMode, "fuzzy-indent");
  assert.equal(await fs.readFile(crlfFile, "utf8"), "if (ok) {\r\n    const val = 42;\r\n    return val;\r\n}\r\n");

  // Pass 1: accidental outer code fence stripped
  const fenceRes = await applyMultiEdit({
    cwd: f.cwd,
    stateDir: f.stateDir,
    input: { files: [{ path: "win.ts", edits: [{ oldText: "```ts\n    const val = 42;\n```", newText: "```ts\n    const val = 99;\n```" }] }] },
  });
  assert.equal(fenceRes.matchMode, "fuzzy-fence");
  assert.match(await fs.readFile(crlfFile, "utf8"), /const val = 99;/);

  // VETO-4: ambiguous fuzzy-ws (>= 2 matches) MUST FAIL CLOSED
  const ambigWs = path.join(f.cwd, "ambig-ws.ts");
  await fs.writeFile(ambigWs, "return 1;  \nreturn 1;\t\n");
  await assert.rejects(
    applyMultiEdit({ cwd: f.cwd, stateDir: f.stateDir, input: { files: [{ path: "ambig-ws.ts", edits: [{ oldText: "return 1;", newText: "return 2;" }] }] } }),
    { code: "multi_edit_context" },
  );
  assert.equal(await fs.readFile(ambigWs, "utf8"), "return 1;  \nreturn 1;\t\n");

  // VETO-4: ambiguous fuzzy-indent (>= 2 matches) MUST FAIL CLOSED
  const ambigIndent = path.join(f.cwd, "ambig-indent.ts");
  await fs.writeFile(ambigIndent, "  const k = 1;\n    const k = 1;\n");
  await assert.rejects(
    applyMultiEdit({ cwd: f.cwd, stateDir: f.stateDir, input: { files: [{ path: "ambig-indent.ts", edits: [{ oldText: "const k = 1;", newText: "const k = 2;" }] }] } }),
    { code: "multi_edit_context" },
  );
  assert.equal(await fs.readFile(ambigIndent, "utf8"), "  const k = 1;\n    const k = 1;\n");
});

test("5-pass fuzzy apply_patch strips outer fence, supports fuzzy-ws/fuzzy-indent fail-closed, and hashline anchors", async (t) => {
  const f = await fixture(t);
  const file = path.join(f.cwd, "demo.js");
  await fs.writeFile(file, "function run() {\r\n    const a = 1;  \r\n    return a;\r\n}\r\n");

  // Outer code fence + uniform indentation delta + CRLF preservation
  const fencedPatch = [
    "```diff",
    "*** Begin Patch",
    "*** Update File: demo.js",
    "@@",
    " const a = 1;",
    "-return a;",
    "+return a + 1;",
    "*** End Patch",
    "```",
  ].join("\n");

  const preview = await previewPatch({ cwd: f.cwd, patch: fencedPatch });
  assert.ok(preview.fuzzyTags.includes("fuzzy-fence"));
  assert.ok(preview.fuzzyTags.includes("fuzzy-indent"));
  assert.equal(preview.preimages[0].sha, sha256(await fs.readFile(file)));

  const applied = await applyPatch({ cwd: f.cwd, stateDir: f.stateDir, patch: fencedPatch });
  assert.equal(applied.matchMode, "fuzzy-indent");
  assert.equal(await fs.readFile(file, "utf8"), "function run() {\r\n    const a = 1;  \r\n    return a + 1;\r\n}\r\n");

  // Hashline anchor inside apply_patch (`@@ L3#xxxx`)
  const line3Hash = computeLineHash("    return a + 1;");
  const hashPatch = [
    "*** Begin Patch",
    "*** Update File: demo.js",
    `@@ L3#${line3Hash}`,
    "-    return a + 1;",
    "+    return a + 2;",
    "*** End Patch",
  ].join("\n");
  const hashRes = await applyPatch({ cwd: f.cwd, stateDir: f.stateDir, patch: hashPatch });
  assert.ok(hashRes.fuzzyTags.includes("hashline"));
  assert.match(await fs.readFile(file, "utf8"), /return a \+ 2;/);

  // VETO-4: ambiguous fuzzy-indent in apply_patch MUST reject
  await fs.writeFile(path.join(f.cwd, "dup.js"), "  doWork();\n    doWork();\n");
  const ambigPatch = ["*** Begin Patch", "*** Update File: dup.js", "@@", "-doWork();", "+doMore();", "*** End Patch"].join("\n");
  await assert.rejects(applyPatch({ cwd: f.cwd, stateDir: f.stateDir, patch: ambigPatch }), /Ambiguous patch context/);

  // Standalone parsePatch still rejects non-patch fenced code blocks
  assert.throws(() => patchFormat.parsePatch("```js\nconsole.log(1);\n```"), /Expected complete patch delimiters/);
});

test("hashline.cjs formats anchors, relocates unique shifted lines, fails closed on ambiguity, and preserves BOM + CRLF", () => {
  const raw = Buffer.from("\ufeffalpha\r\nbeta\r\ngamma\r\n", "utf8");
  const formatted = formatHashlines("alpha\r\nbeta\r\ngamma");
  assert.match(formatted, /^L1#[a-f0-9]{4} \| alpha\nL2#[a-f0-9]{4} \| beta\nL3#[a-f0-9]{4} \| gamma$/);

  const betaHash = computeLineHash("beta");
  assert.deepEqual(parseHashlineAnchor(`L2#${betaHash}`), { line: 2, hash: betaHash });

  // Relocated unique line succeeds even if line number shifted
  const relocated = resolveHashlineAnchor(["header", "alpha", "beta", "gamma"], `L2#${betaHash}`);
  assert.equal(relocated.ok, true);
  assert.equal(relocated.index, 2);
  assert.equal(relocated.relocated, true);

  // Ambiguous relocated hash fails closed
  const dup = resolveHashlineAnchor(["header", "beta", "beta"], `L1#${betaHash}`);
  assert.equal(dup.ok, false);
  assert.equal(dup.error, "ambiguous_anchor");

  // Edit preserves BOM & CRLF
  const edited = applyHashlineEdits(raw, [{ anchor: `L2#${betaHash}`, newText: "BETA_UPDATED" }]);
  assert.equal(edited.matchMode, "hashline");
  assert.equal(edited.beforeSha, sha256(raw));
  assert.deepEqual(edited.data, Buffer.from("\ufeffalpha\r\nBETA_UPDATED\r\ngamma\r\n", "utf8"));
});

test("Agent Loop-Breaker nudges then hard-trips on 3x identical errors, 2x ping-pong A->B->A->B, and 5x consecutive errors", () => {
  // 1. Identical failing tool args (3x)
  const b1 = createLoopBreaker();
  assert.equal(b1.beforeToolCall("edit", { path: "a.ts", oldText: "x" }).action, "allow");
  assert.equal(b1.afterToolResult("edit", { path: "a.ts", oldText: "x" }, true, "not found").action, "allow");
  assert.equal(b1.beforeToolCall("edit", { path: "a.ts", oldText: "x" }).action, "allow");
  assert.equal(b1.afterToolResult("edit", { path: "a.ts", oldText: "x" }, true, "not found").action, "nudge");
  assert.equal(b1.beforeToolCall("edit", { path: "a.ts", oldText: "x" }).action, "allow");
  const trip1 = b1.afterToolResult("edit", { path: "a.ts", oldText: "x" }, true, "not found");
  assert.equal(trip1.action, "trip");
  assert.equal(trip1.kind, "identical-failure");
  assert.equal(b1.beforeToolCall("edit", { path: "a.ts", oldText: "x" }).action, "trip");

  // 2. Ping-pong A -> B -> A -> B (2x cycle)
  const b2 = createLoopBreaker();
  assert.equal(b2.beforeToolCall("read", { path: "a.ts" }).action, "allow");
  assert.equal(b2.afterToolResult("read", { path: "a.ts" }, false).action, "allow");
  assert.equal(b2.beforeToolCall("read", { path: "b.ts" }).action, "allow");
  assert.equal(b2.afterToolResult("read", { path: "b.ts" }, false).action, "allow");
  assert.equal(b2.beforeToolCall("read", { path: "a.ts" }).action, "allow");
  assert.equal(b2.afterToolResult("read", { path: "a.ts" }, false).action, "nudge");
  const trip2 = b2.beforeToolCall("read", { path: "b.ts" });
  assert.equal(trip2.action, "trip");
  assert.equal(trip2.kind, "ping-pong-cycle");

  // 3. Consecutive tool errors (5x) with distinct args
  const b3 = createLoopBreaker();
  for (let i = 1; i <= 5; i++) {
    assert.equal(b3.beforeToolCall("bash", { command: `cmd-${i}` }).action, "allow");
    const res = b3.afterToolResult("bash", { command: `cmd-${i}` }, true, `fail ${i}`);
    if (i === 3) assert.equal(res.action, "nudge");
    if (i === 5) {
      assert.equal(res.action, "trip");
      assert.equal(res.kind, "consecutive-errors");
    }
  }
});
