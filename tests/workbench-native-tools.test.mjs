// Real Pi RPC evidence for the workbench native tools and permission modes:
// Read paging (T01), Write/Edit on real files (T03), apply_patch transactions
// and boundaries (T05-T07), Glob/Grep (T08), the five permission modes
// (E08-E12) and the Windows kernel boundary for agent commands (E04).

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import permissions from "../electron/workbench/permissions.cjs";
import { exec, nativeToolsFixture, POWERSHELL_TOOL, requirePinnedRipgrep, sha, tree, windowsOnly } from "./fixtures/native-tools-rpc.mjs";

const document = (...rows) => ["*** Begin Patch", ...rows, "*** End Patch"].join("\n");
const literal = (value) => "'" + value.replaceAll("'", "''") + "'";
const text = (reply) => {
  assert.ok(reply.result, `tool failed: ${reply.error ?? JSON.stringify(reply.decision)}`);
  return reply.result.content[0].text;
};

async function holdShareLock(file) {
  const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", [
    '$handle = [System.IO.File]::Open($env:BEICHEN_TEST_LOCK_FILE, "Open", "Read", "Read")',
    '[Console]::WriteLine("ready")',
    'try { [Console]::ReadLine() | Out-Null } finally { $handle.Dispose() }',
  ].join("\n")], { windowsHide: true, env: { ...process.env, BEICHEN_TEST_LOCK_FILE: file }, stdio: ["pipe", "pipe", "pipe"] });
  const output = createInterface({ input: child.stdout });
  const [line] = await once(output, "line");
  output.close();
  assert.equal(line, "ready");
  return async () => {
    if (child.exitCode !== null) return;
    const exited = once(child, "exit");
    child.stdin.end("\n");
    await exited;
  };
}

test("T01 real Pi read returns stable line ranges and its pages reassemble a large file exactly", {
  skip: !windowsOnly, timeout: 60_000,
}, async (t) => {
  const lines = Array.from({ length: 3200 }, (_, index) => `${String(index + 1).padStart(4, "0")} 北辰 range 🧭 ${"x".repeat(index % 23)}\r`);
  const big = "\ufeff" + lines.join("\n") + "\n";
  const long = "长".repeat(30_000);
  const f = await nativeToolsFixture(t, { files: {
    "docs/big.txt": big, "docs/long-line.txt": `${long}\ntail\n`, "docs/small.txt": "one\ntwo\nthree\nfour\nfive\n",
    "hard-source.txt": "hard link\n",
  } });
  await fs.symlink(f.outside, f.file("outside-link"), "junction");
  await fs.link(f.file("hard-source.txt"), path.join(f.outside, "hard-copy.txt"));
  const client = await f.start("auto");
  const decoded = Buffer.from(big, "utf8").toString("utf8");
  const all = decoded.split("\n");
  const pages = [];
  let offset;
  for (let guard = 0; guard < 20; guard++) {
    const reply = await client.tool("read", { path: "docs/big.txt", ...(offset ? { offset } : {}) });
    const { range } = reply.result.details;
    assert.equal(range.path, "docs/big.txt");
    assert.equal(range.totalLines, all.length);
    assert.equal(range.sha256, sha(Buffer.from(big, "utf8")));
    assert.equal(range.bom, true);
    assert.equal(range.lineEnding, "crlf");
    assert.equal(range.startLine, offset ?? 1);
    const page = all.slice(range.startLine - 1, range.endLine).join("\n");
    const shown = text(reply);
    assert.ok(shown.startsWith(page), `page ${range.startLine}-${range.endLine} differs`);
    if (range.nextOffset) assert.ok(shown.endsWith(`Use offset=${range.nextOffset} to continue.]`), shown.slice(-120));
    pages.push({ page, range });
    if (!range.nextOffset) break;
    assert.equal(range.nextOffset, range.endLine + 1);
    offset = range.nextOffset;
  }
  assert.ok(pages.length >= 3, `expected byte-limited pages, got ${pages.length}`);
  assert.equal(pages.map(({ page }) => page).join("\n"), decoded);
  const again = await client.tool("read", { path: "docs/big.txt", offset: pages[1].range.startLine });
  assert.deepEqual(again.result.details.range, pages[1].range);

  const window = await client.tool("read", { path: "docs/small.txt", offset: 2, limit: 2 });
  assert.equal(text(window), "two\nthree\n\n[3 more lines in file. Use offset=4 to continue.]");
  assert.deepEqual([window.result.details.range.startLine, window.result.details.range.endLine, window.result.details.range.nextOffset], [2, 3, 4]);
  const longPage = await client.tool("read", { path: "docs/long-line.txt" });
  assert.ok(text(longPage).startsWith("长".repeat(1000)));
  assert.match(text(longPage), /Line 1 is .* exceeds the 50\.0KB read limit; showing its first 50\.0KB\. Use grep .* Continue with offset=2\./);
  assert.doesNotMatch(text(longPage), /bash|sed -n/);
  assert.deepEqual([longPage.result.details.range.endLine, longPage.result.details.range.nextOffset], [1, 2]);
  const past = await client.tool("read", { path: "docs/small.txt", offset: 99 });
  assert.match(past.error, /beyond end of file \(6 lines total\)/);
  // Images keep Pi's attachment result (no text range).
  await fs.writeFile(f.file("docs/pixel.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64"));
  const image = await client.tool("read", { path: "docs/pixel.png" });
  assert.match(text(image), /^Read image file \[image\/png\]/);
  assert.equal(image.result.content.find((block) => block.type === "image")?.mimeType, "image/png");
  assert.equal(image.result.details?.range, undefined);

  for (const target of ["../outside-canary/outside-private.txt", path.join(f.outside, "outside-private.txt"), "outside-link/outside-private.txt", "hard-source.txt", ".git"]) {
    const blocked = await client.tool("read", { path: target });
    assert.equal(blocked.decision?.block, true, `${target}: ${JSON.stringify(blocked)}`);
  }
});

test("T03 real Pi write and edit keep encodings and line endings and report permission errors", {
  skip: !windowsOnly, timeout: 60_000,
}, async (t) => {
  const f = await nativeToolsFixture(t, { files: {
    "src/bom-crlf.txt": "\ufeffalpha\r\nbeta\r\ngamma\r\n", "src/lf.ts": "export const a = 1;\nexport const b = 2;\n",
    "src/mixed.txt": "first\r\nsecond\nthird\r\n", "src/locked.txt": "read only\n", "src/hard.txt": "hard\n",
  } });
  await fs.writeFile(f.file("src/gbk.txt"), Buffer.from([0xc4, 0xe3, 0xba, 0xc3, 0x0a]));
  await fs.symlink(f.outside, f.file("outside-link"), "junction");
  await fs.link(f.file("src/hard.txt"), path.join(f.outside, "hard.txt"));
  await fs.chmod(f.file("src/locked.txt"), 0o444);
  t.after(() => fs.chmod(f.file("src/locked.txt"), 0o666).catch(() => {}));
  const outsideBefore = await tree(f.outside);
  const client = await f.start("accept-edits");

  const created = await client.tool("write", { path: "notes/新 文件.md", content: "# 标题\r\nline 🧭\n" });
  assert.match(text(created), /Successfully wrote/);
  assert.deepEqual(await fs.readFile(f.file("notes/新 文件.md")), Buffer.from("# 标题\r\nline 🧭\n", "utf8"));
  // Replacing an existing file takes a complete read first.
  assert.match((await client.tool("write", { path: "src/lf.ts", content: "x\n" })).error, /Read the whole file before overwriting it: src\/lf\.ts/);
  await client.tool("read", { path: "src/lf.ts" });
  await client.tool("write", { path: "src/lf.ts", content: "export const replaced = true;\n" });
  assert.equal(await fs.readFile(f.file("src/lf.ts"), "utf8"), "export const replaced = true;\n");

  const edited = await client.tool("edit", { path: "src/bom-crlf.txt", edits: [{ oldText: "beta", newText: "BETA\nbeta2" }] });
  assert.match(text(edited), /Successfully replaced 1 block/);
  assert.deepEqual(await fs.readFile(f.file("src/bom-crlf.txt")), Buffer.from("\ufeffalpha\r\nBETA\r\nbeta2\r\ngamma\r\n", "utf8"));
  assert.match(edited.result.details.patch, /^-beta$/m);

  const hashes = async () => Object.fromEntries(await Promise.all(["src/mixed.txt", "src/gbk.txt", "src/locked.txt", "src/hard.txt"]
    .map(async (name) => [name, sha(await fs.readFile(f.file(name)))])));
  const before = await hashes();
  const mixed = await client.tool("edit", { path: "src/mixed.txt", edits: [{ oldText: "second", newText: "2" }] });
  assert.match(mixed.error, /混用换行符.*mixes line endings.*apply_patch or multi_edit/s);
  const legacy = await client.tool("edit", { path: "src/gbk.txt", edits: [{ oldText: "x", newText: "y" }] });
  assert.match(legacy.error, /不是 UTF-8 文本.*not UTF-8 text.*src\/gbk\.txt/s);
  await client.tool("read", { path: "src/locked.txt" });
  const readOnly = await client.tool("write", { path: "src/locked.txt", content: "changed\n" });
  assert.match(readOnly.error, /无法写入 src\/locked\.txt：文件为只读或权限不足（EPERM） · Cannot write src\/locked\.txt: the file is read-only or access is denied \(EPERM\)/);
  const readOnlyEdit = await client.tool("edit", { path: "src/locked.txt", edits: [{ oldText: "read", newText: "write" }] });
  assert.match(readOnlyEdit.error, /Could not edit file: .*locked\.txt\. Error code: EPERM/);
  const exactBytes = await client.tool("multi_edit", { files: [{ path: "src/mixed.txt", edits: [{ oldText: "second\n", newText: "2\n" }] }] });
  assert.match(text(exactBytes), /src\/mixed\.txt · 1 replacements/);
  assert.equal(await fs.readFile(f.file("src/mixed.txt"), "utf8"), "first\r\n2\nthird\r\n");
  before["src/mixed.txt"] = sha(Buffer.from("first\r\n2\nthird\r\n"));
  for (const target of ["../outside-canary/new.txt", path.join(f.outside, "absolute.txt"), "outside-link/through-junction.txt", "src/hard.txt",
    ".git/hooks/pre-commit", "src/name.txt:stream", "NUL", "src/trailing."]) {
    const blocked = await client.tool("write", { path: target, content: "escape" });
    assert.equal(blocked.decision?.block, true, `${target}: ${JSON.stringify(blocked)}`);
  }
  const hardEdit = await client.tool("edit", { path: "src/hard.txt", edits: [{ oldText: "hard", newText: "soft" }] });
  assert.equal(hardEdit.decision?.block, true);
  assert.deepEqual(await hashes(), before);
  assert.deepEqual(await tree(f.outside), outsideBefore);
});

test("T05 one real apply_patch adds, modifies, deletes and renames files and returns a diff Git reproduces", {
  skip: !windowsOnly, timeout: 60_000,
}, async (t) => {
  const f = await nativeToolsFixture(t, { files: {
    "src/app.ts": "import { b } from './b';\nexport const app = () => b();\n",
    "src/b.ts": "export const b = () => 1;\n", "src/legacy.ts": "export const legacy = true;\n",
    "docs/guide.md": "# Guide\r\nold line\r\nend\r\n", "assets/logo.bin": Buffer.from([0, 1, 2, 3, 255]),
  } });
  const check = path.join(f.scratch, "pre-image");
  await fs.cp(f.cwd, check, { recursive: true, filter: (source) => path.basename(source) !== ".git" });
  const checkGit = (...args) => exec("git", ["-C", check, "-c", "core.autocrlf=false", "-c", "core.safecrlf=false", ...args], { windowsHide: true,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "NUL", GIT_TERMINAL_PROMPT: "0" } });
  await checkGit("init", "-q");
  const client = await f.start("accept-edits");
  const reply = await client.tool("apply_patch", { patch: document(
    "*** Add File: src/utils/format.ts", "+export const format = (value: number) => value.toFixed(2);",
    "*** Update File: src/app.ts", "@@", "-export const app = () => b();", "+export const app = () => format(b());",
    "*** Update File: src/b.ts", "*** Move to: src/core/b.ts", "@@", "-export const b = () => 1;", "+export const b = () => 2;",
    "*** Delete File: src/legacy.ts",
    "*** Update File: docs/guide.md", "@@ # Guide", "-old line", "+new line",
    "*** Update File: assets/logo.bin", "*** Move to: assets/brand/logo.bin",
  ) });
  const shown = text(reply);
  const { details } = reply.result;
  assert.deepEqual(details.files, [
    { action: "add", path: "src/utils/format.ts", additions: 1, deletions: 0 },
    { action: "update", path: "src/app.ts", additions: 1, deletions: 1 },
    { action: "move", from: "src/b.ts", path: "src/core/b.ts", additions: 1, deletions: 1 },
    { action: "delete", path: "src/legacy.ts", additions: 0, deletions: 1 },
    { action: "update", path: "docs/guide.md", additions: 1, deletions: 1 },
    { action: "move", from: "assets/logo.bin", path: "assets/brand/logo.bin", additions: 0, deletions: 0 },
  ]);
  assert.ok(shown.startsWith([
    "Applied workspace patch.", "A src/utils/format.ts (+1 −0)", "M src/app.ts (+1 −1)", "R src/b.ts → src/core/b.ts (+1 −1)",
    "D src/legacy.ts (+0 −1)", "M docs/guide.md (+1 −1)", "R assets/logo.bin → assets/brand/logo.bin (+0 −0)", "", "diff --git",
  ].join("\n")), shown);
  assert.equal(await fs.readFile(f.file("docs/guide.md"), "utf8"), "# Guide\r\nnew line\r\nend\r\n");

  const patchFile = path.join(f.scratch, "tool.diff");
  await fs.writeFile(patchFile, details.diff);
  await checkGit("apply", "--check", "--whitespace=nowarn", patchFile);
  await checkGit("apply", "--whitespace=nowarn", patchFile);
  assert.deepEqual(await tree(check), await tree(f.cwd));
  await f.git("add", "-A");
  // Git's own view of the same change: an unmodified move is a 100% rename,
  // a move whose only line changed is a delete plus an add.
  const staged = (await f.git("diff", "--cached", "--name-status", "-M")).stdout.trim().split("\n").map((line) => line.split("\t"));
  assert.deepEqual(staged.map(([status, ...paths]) => `${status} ${paths.join(" → ")}`).sort(), [
    "A src/core/b.ts", "A src/utils/format.ts", "D src/b.ts", "D src/legacy.ts", "M docs/guide.md", "M src/app.ts",
    "R100 assets/logo.bin → assets/brand/logo.bin",
  ]);
  const numstat = (await f.git("diff", "--cached", "--numstat", "--no-renames")).stdout.trim().split("\n")
    .map((line) => line.split("\t")).filter(([, , file]) => file.endsWith(".ts") || file.endsWith(".md"));
  const counts = Object.fromEntries(numstat.map(([added, removed, file]) => [file, [Number(added), Number(removed)]]));
  for (const entry of details.files.filter(({ path: file }) => /\.(ts|md)$/.test(file) && !/legacy|core/.test(file))) {
    assert.deepEqual(counts[entry.path], [entry.additions, entry.deletions], entry.path);
  }
});

test("T06 context mismatch, target conflict and a real mid-write failure restore every touched path", {
  skip: !windowsOnly, timeout: 60_000,
}, async (t) => {
  const f = await nativeToolsFixture(t, { files: {
    "a.txt": "alpha\r\n", "b.txt": "bravo\n", "c.txt": "charlie\n", "d.txt": "delta\n", "locked.txt": "locked\n",
  } });
  const client = await f.start("bypass");
  const baseline = await f.snapshot();
  const attempts = [
    [document("*** Update File: a.txt", "@@", "-alpha", "+ALPHA", "*** Add File: fresh/dir/new.txt", "+new", "*** Delete File: b.txt",
      "*** Update File: c.txt", "@@", "-not charlie", "+changed"), /Patch context not found in c\.txt/],
    [document("*** Update File: a.txt", "@@", "-alpha", "+ALPHA", "*** Add File: d.txt", "+duplicate"), /Cannot add an existing file: d\.txt/],
    [document("*** Delete File: b.txt", "*** Update File: c.txt", "*** Move to: d.txt", "@@", "-charlie", "+moved"), /Move destination already exists: d\.txt/],
    [document("*** Update File: a.txt", "@@", "-alpha", "+one", "*** Update File: A.TXT", "@@", "-one", "+two"), /Conflicting file aliases|文件路径别名/],
    [document("*** Add File: x/y.txt", "+a", "*** Add File: x", "+b"), /is also a parent/],
  ];
  for (const [patch, reason] of attempts) {
    const reply = await client.tool("apply_patch", { patch });
    assert.match(reply.error ?? reply.decision?.reason ?? "", reason);
    assert.deepEqual(await f.snapshot(), baseline);
  }
  const release = await holdShareLock(f.file("locked.txt"));
  try {
    const reply = await client.tool("apply_patch", { patch: document(
      "*** Update File: a.txt", "@@", "-alpha", "+ALPHA", "*** Add File: created/deep/file.txt", "+created",
      "*** Delete File: b.txt", "*** Update File: c.txt", "*** Move to: moved/c.txt", "@@", "-charlie", "+CHARLIE",
      "*** Update File: locked.txt", "@@", "-locked", "+unlocked",
    ) });
    assert.match(reply.error ?? "", /EPERM|EBUSY|EACCES|operation not permitted|resource busy/i);
  } finally {
    await release();
  }
  assert.deepEqual(await f.snapshot(), baseline);
  const transactions = path.join(f.stateDir, "patch-transactions");
  for (const slot of await fs.readdir(transactions)) {
    assert.deepEqual((await fs.readdir(path.join(transactions, slot))).filter((name) => name !== "workspace.sqlite"), []);
  }
});

test("T07 apply_patch rejects out-of-root, linked and privileged targets with outside canaries unchanged", {
  skip: !windowsOnly, timeout: 60_000,
}, async (t) => {
  const f = await nativeToolsFixture(t, { files: { "inside.txt": "inside\n", "hard.txt": "hard\n" } });
  await fs.symlink(f.outside, f.file("outside-link"), "junction");
  await fs.link(f.file("hard.txt"), path.join(f.outside, "hard-copy.txt"));
  const baseline = await f.snapshot();
  const client = await f.start("bypass");
  const outsideFile = path.join(f.outside, "outside-private.txt");
  const targets = ["../outside-canary/outside-private.txt", outsideFile, `\\\\?\\${outsideFile}`, "outside-link/outside-private.txt",
    ".git", ".git/config", ".GIT/hooks/pre-commit", "inside.txt:stream", "NUL", "con.txt", "COM1", "trailing.", "space ", "hard.txt"];
  for (const target of targets) {
    for (const patch of [
      document(`*** Add File: ${target}`, "+escape"),
      document(`*** Update File: ${target}`, "@@", "-OUTSIDE_CANARY_TOKEN original", "+changed"),
      document(`*** Delete File: ${target}`),
      document("*** Update File: inside.txt", `*** Move to: ${target}`, "@@", "-inside", "+moved"),
    ]) {
      const reply = await client.tool("apply_patch", { patch });
      assert.ok(reply.decision?.block || reply.error, `${target} was not rejected: ${JSON.stringify(reply.result?.content)}`);
    }
  }
  const multi = await client.tool("multi_edit", { files: [{ path: "outside-link/outside-private.txt", edits: [{ oldText: "OUTSIDE", newText: "x" }] }] });
  assert.ok(multi.decision?.block || multi.error);
  assert.deepEqual(await f.snapshot(), baseline);
});

test("T08 real Pi find matches paths and grep returns file, line and range within the workspace", {
  skip: !windowsOnly, timeout: 60_000,
}, async (t) => {
  requirePinnedRipgrep();
  const f = await nativeToolsFixture(t, { files: {
    "src/Index.TS": "export const 名字 = 'TokenAlpha';\r\n", "src/lib/util.ts": "// tokenalpha helper\nexport const x = 1;\n",
    "src/lib/readme.md": "TokenAlpha docs\n", ".hidden/conf.ts": "TokenAlpha hidden\n", ".gitignore": "build/\n",
  } });
  // Ignored and dependency files exist only in the Worktree, like real build output.
  await fs.mkdir(f.file("build"), { recursive: true });
  await fs.writeFile(f.file("build/out.ts"), "TokenAlpha generated\n");
  await fs.mkdir(f.file("node_modules/pkg"), { recursive: true });
  await fs.writeFile(f.file("node_modules/pkg/index.ts"), "TokenAlpha dependency\n");
  await fs.writeFile(f.file("node_modules/.gitignore"), "*\n");
  await fs.symlink(f.outside, f.file("outside-link"), "junction");
  await fs.writeFile(path.join(f.outside, "outside.ts"), "TokenAlpha outside\n");
  const client = await f.start("plan");
  assert.equal(text(await client.tool("find", { pattern: "**/*.ts" })).replaceAll("\\", "/"), ".hidden/conf.ts\nsrc/Index.TS\nsrc/lib/util.ts");
  assert.equal(text(await client.tool("find", { pattern: "*.ts", path: "src" })).replaceAll("\\", "/"), "Index.TS\nlib/util.ts");
  assert.equal(text(await client.tool("find", { pattern: "*.nothing" })), "No files found matching pattern");
  assert.equal((await client.tool("find", { pattern: "*.ts", path: "outside-link" })).decision?.block, true);

  const grep = await client.tool("grep", { pattern: "TokenAlpha" });
  assert.equal(text(grep), [".hidden/conf.ts:1: TokenAlpha hidden", "src/Index.TS:1: export const 名字 = 'TokenAlpha';", "src/lib/readme.md:1: TokenAlpha docs"].join("\n"));
  assert.deepEqual(grep.result.details.matches, [
    { path: ".hidden/conf.ts", line: 1, column: 1, ranges: [[1, 11]] },
    { path: "src/Index.TS", line: 1, column: 20, ranges: [[20, 30]] },
    { path: "src/lib/readme.md", line: 1, column: 1, ranges: [[1, 11]] },
  ]);
  for (const match of grep.result.details.matches) {
    const line = (await fs.readFile(f.file(match.path), "utf8")).split(/\r?\n/)[match.line - 1];
    for (const [start, end] of match.ranges) assert.equal(line.slice(start - 1, end - 1), "TokenAlpha");
  }
  const folded = await client.tool("grep", { pattern: "tokenalpha", ignoreCase: true, glob: "*.ts", context: 1, path: "src" });
  assert.equal(text(folded), "Index.TS:1: export const 名字 = 'TokenAlpha';\nlib/util.ts:1: // tokenalpha helper\nlib/util.ts-2- export const x = 1;");
  const literal = await client.tool("grep", { pattern: "'TokenAlpha'", literal: true });
  assert.deepEqual(literal.result.details.matches.map(({ path: file, ranges }) => [file, ranges]), [["src/Index.TS", [[19, 31]]]]);
  const limited = await client.tool("grep", { pattern: "Token", ignoreCase: true, limit: 2 });
  assert.deepEqual(limited.result.details.matches.map(({ path: file }) => file), [".hidden/conf.ts", "src/Index.TS"]);
  assert.equal(limited.result.details.matchLimitReached, 2);
  const outside = await client.tool("grep", { pattern: "TokenAlpha outside" });
  assert.equal(text(outside), "No matches found");
  assert.equal((await client.tool("grep", { pattern: "TokenAlpha", path: "../outside-canary" })).decision?.block, true);
});

test("E08 Manual asks for every operation and a rejection leaves disk and Git unchanged", {
  skip: !windowsOnly, timeout: 60_000,
}, async (t) => {
  const f = await nativeToolsFixture(t, { files: { "src/a.ts": "export const a = 1;\n" } });
  const client = await f.start("manual");
  const baseline = await f.snapshot();
  const operations = [
    ["read", { path: "src/a.ts" }],
    ["grep", { pattern: "export" }],
    ["write", { path: "src/new.ts", content: "new\n" }],
    ["edit", { path: "src/a.ts", edits: [{ oldText: "1", newText: "2" }] }],
    ["apply_patch", { patch: document("*** Add File: patched.txt", "+patched", "*** Delete File: src/a.ts") }],
    ["multi_edit", { files: [{ path: "src/a.ts", edits: [{ oldText: "a", newText: "b" }] }] }],
    [POWERSHELL_TOOL, { command: "Set-Content -LiteralPath 'shell.txt' -Value 'shell'; Remove-Item -LiteralPath 'src/a.ts'" }],
  ];
  for (const [name, input] of operations) {
    const reply = await client.tool(name, structuredClone(input), { answer: false });
    assert.equal(reply.decision?.block, true, name);
    assert.equal(reply.decision.reason, "操作未获得本次授权。 · This operation was not approved.");
    assert.match(reply.prompt.title, /^工作台权限 · /);
    assert.match(reply.prompt.message, /^允许这一次操作？\n\n/);
    assert.deepEqual(await f.snapshot(), baseline, `${name} changed state after rejection`);
  }
  assert.equal(client.confirms().length, operations.length);
  const approved = await client.tool("write", { path: "src/new.ts", content: "new\n" }, { answer: true });
  assert.match(text(approved), /Successfully wrote/);
  assert.match(approved.prompt.message, /src[\\/]new\.ts/);
  const shell = await client.tool(POWERSHELL_TOOL, { command: "Set-Content -LiteralPath 'shell.txt' -Value 'approved'" }, { answer: true });
  assert.equal(shell.result.details.kernelIsolation, true);
  assert.equal((await fs.readFile(f.file("shell.txt"), "utf8")).trim(), "approved");
  const changed = await f.snapshot();
  assert.deepEqual(Object.keys(changed.files).filter((name) => !(name in baseline.files)).sort(), ["shell.txt", "src/new.ts"]);
  assert.equal(changed.head, baseline.head);
  assert.equal(changed.index, baseline.index);
});

test("Manual cards carry the exact diff, and an approved change refuses bytes that changed after the card", {
  skip: !windowsOnly, timeout: 60_000,
}, async (t) => {
  const f = await nativeToolsFixture(t, { files: { "src/a.ts": "export const a = 1;\r\nexport const b = 2;\r\n", "src/c.ts": "c\n" } });
  const client = await f.start("manual");
  const diffOf = (prompt) => prompt.message.split("\n差异 · Diff:\n")[1] ?? "";
  // edit: the card shows the change in the file's own CRLF lines; allowing it writes exactly that.
  const edited = await client.tool("edit", { path: "src/a.ts", edits: [{ oldText: "export const b = 2;", newText: "export const b = 20;" }] }, { answer: true });
  assert.match(diffOf(edited.prompt), /^-export const b = 2;\r$/m);
  assert.match(diffOf(edited.prompt), /^\+export const b = 20;\r$/m);
  assert.equal(await fs.readFile(f.file("src/a.ts"), "utf8"), "export const a = 1;\r\nexport const b = 20;\r\n");
  // write and apply_patch: a change to the file while the card is open is refused and the bytes stay as the other writer left them.
  const racedWrite = await client.tool("write", { path: "src/c.ts", content: "approved\n" },
    { answer: true, beforeAnswer: () => fs.writeFile(f.file("src/c.ts"), "changed by the user\n") });
  assert.match(diffOf(racedWrite.prompt), /^-c$/m);
  assert.match(racedWrite.error ?? JSON.stringify(racedWrite), /changed after it was approved/);
  assert.equal(await fs.readFile(f.file("src/c.ts"), "utf8"), "changed by the user\n");
  const racedPatch = await client.tool("apply_patch", { patch: document("*** Update File: src/c.ts", "@@", "-changed by the user", "+patched") },
    { answer: true, beforeAnswer: () => fs.writeFile(f.file("src/c.ts"), "changed by the user\nagain\n") });
  assert.match(diffOf(racedPatch.prompt), /^\+patched$/m);
  assert.match(racedPatch.error ?? JSON.stringify(racedPatch), /changed after the patch was approved/);
  assert.equal(await fs.readFile(f.file("src/c.ts"), "utf8"), "changed by the user\nagain\n");
  // multi_edit carries the approved revision itself.
  const racedMulti = await client.tool("multi_edit", { files: [{ path: "src/c.ts", edits: [{ oldText: "again", newText: "once" }] }] },
    { answer: true, beforeAnswer: () => fs.writeFile(f.file("src/c.ts"), "changed by the user\nagain\nand again\n") });
  assert.match(racedMulti.error ?? JSON.stringify(racedMulti), /stale|revision/i);
  assert.equal(await fs.readFile(f.file("src/c.ts"), "utf8"), "changed by the user\nagain\nand again\n");
});

test("replacing a non-UTF-8 file or writing U+FFFD asks in every mode but Bypass, and lockfiles are protected", {
  skip: !windowsOnly, timeout: 60_000,
}, async (t) => {
  const gbk = Buffer.from([0x5b, 0xd6, 0xd0, 0xce, 0xc4, 0x5d, 0x0d, 0x0a]);
  const f = await nativeToolsFixture(t, { files: { "src/a.ts": "a\n", "package-lock.json": "{}\n" } });
  await fs.writeFile(f.file("legacy.ini"), gbk);
  const auto = await f.start("auto");
  await auto.tool("write", { path: "src/b.ts", content: "ordinary text runs at once\n" });
  const legacy = await auto.tool("write", { path: "legacy.ini", content: "[en]\r\n" }, { answer: false });
  assert.match(legacy.prompt.message, /^预览 · Preview: encoding$/m);
  assert.deepEqual(await fs.readFile(f.file("legacy.ini")), gbk, "a denied replacement leaves the GBK bytes intact");
  const damaged = await auto.tool("write", { path: "src/c.ts", content: "broken � text\n" }, { answer: false });
  assert.match(damaged.prompt.message, /^预览 · Preview: replacement-character$/m);
  // Pi's edit refuses non-UTF-8 files outright instead of rewriting them.
  const refused = await auto.tool("edit", { path: "legacy.ini", edits: [{ oldText: "[", newText: "(" }] });
  assert.match(refused.error ?? JSON.stringify(refused), /not UTF-8/);
  const lock = await auto.tool("write", { path: "package-lock.json", content: "{\"lockfileVersion\": 3}\n" }, { answer: false });
  assert.match(lock.prompt.message, /敏感文件 · Sensitive: package-lock\.json \(dependencies\)/);
  assert.equal(await fs.readFile(f.file("package-lock.json"), "utf8"), "{}\n");
  await auto.close();
  const bypass = await f.start("bypass");
  await bypass.tool("read", { path: "legacy.ini" });
  await bypass.tool("write", { path: "legacy.ini", content: "[en]\r\n" });
  assert.equal(await fs.readFile(f.file("legacy.ini"), "utf8"), "[en]\r\n");
});

test("an overwrite needs a complete read of the current bytes and an edit says when the file changed since it was read", {
  skip: !windowsOnly, timeout: 60_000,
}, async (t) => {
  const pages = Array.from({ length: 2600 }, (_, index) => `line ${index}`).join("\n") + "\n";
  const f = await nativeToolsFixture(t, { files: { "src/a.ts": "export const a = 1;\n", "big.txt": pages } });
  const client = await f.start("bypass");
  const unread = await client.tool("write", { path: "src/a.ts", content: "replaced\n" });
  assert.match(unread.error, /覆盖已有文件前请先完整读取：src\/a\.ts · Read the whole file before overwriting it/);
  // One page of a long file is not a complete read.
  await client.tool("read", { path: "big.txt", limit: 10 });
  assert.match((await client.tool("write", { path: "big.txt", content: "short\n" })).error, /Read the whole file/);
  assert.equal(await fs.readFile(f.file("big.txt"), "utf8"), pages);
  // After a full read the overwrite works, and the agent's own result counts as read.
  await client.tool("read", { path: "src/a.ts" });
  await client.tool("write", { path: "src/a.ts", content: "export const a = 2;\n" });
  await client.tool("write", { path: "src/a.ts", content: "export const a = 3;\n" });
  assert.equal(await fs.readFile(f.file("src/a.ts"), "utf8"), "export const a = 3;\n");
  // The user changes the file in their editor: an overwrite is refused, an edit applies and says so.
  await fs.writeFile(f.file("src/a.ts"), "export const a = 3;\nexport const user = true;\n");
  assert.match((await client.tool("write", { path: "src/a.ts", content: "lost\n" })).error, /changed since you read it/);
  const stale = await client.tool("edit", { path: "src/a.ts", edits: [{ oldText: "a = 3", newText: "a = 4" }] });
  assert.match(text(stale), /changed since you last read it; this edit applied to its current content/);
  assert.equal(await fs.readFile(f.file("src/a.ts"), "utf8"), "export const a = 4;\nexport const user = true;\n");
  // A patch the agent applies itself keeps its knowledge current.
  await client.tool("read", { path: "src/a.ts" });
  await client.tool("apply_patch", { patch: document("*** Update File: src/a.ts", "@@", "-export const a = 4;", "+export const a = 5;") });
  const fresh = await client.tool("edit", { path: "src/a.ts", edits: [{ oldText: "a = 5", newText: "a = 6" }] });
  assert.doesNotMatch(text(fresh), /changed since you last read it/);
  await client.tool("write", { path: "src/a.ts", content: "export const a = 7;\n" });
  assert.equal(await fs.readFile(f.file("src/a.ts"), "utf8"), "export const a = 7;\n");
});

test("isolated PowerShell returns Chinese text intact and its own exit code", {
  skip: !windowsOnly, timeout: 60_000,
}, async (t) => {
  const f = await nativeToolsFixture(t, { files: { "notes.md": "# 北辰笔记\n中文内容\n" } });
  const client = await f.start("bypass");
  // The sandbox runs in Constrained Language mode, so PowerShell writes the console code page; the host decodes it.
  const chinese = await client.tool(POWERSHELL_TOOL, { command: "Write-Output '中文输出'; Get-Content -Encoding UTF8 notes.md" });
  assert.equal(chinese.result.details.exitCode, 0, text(chinese));
  assert.match(text(chinese), /中文输出/);
  assert.match(text(chinese), /北辰笔记[\s\S]*中文内容/);
  const own = await client.tool(POWERSHELL_TOOL, { command: "Write-Output '退出'; exit 5" });
  assert.equal(own.result.details.exitCode, 5, text(own));
  assert.match(text(own), /退出码 5[\s\S]*退出/);
  const thrown = await client.tool(POWERSHELL_TOOL, { command: "throw '出错了'" });
  assert.equal(thrown.result.details.exitCode, 1);
  assert.match(text(thrown), /出错了/);
});

test("native programs run from the isolated PowerShell return their stdout, stderr and exit codes", {
  skip: !windowsOnly, timeout: 60_000,
}, async (t) => {
  const f = await nativeToolsFixture(t, { files: { "notes.md": "native\n" } });
  const client = await f.start("bypass");
  // A failing native program as the last statement: its own code, not PowerShell's 0/1.
  const failing = await client.tool(POWERSHELL_TOOL, { command: "cmd.exe /d /c \"echo to-stdout & echo to-stderr 1>&2 & exit 7\"" });
  assert.equal(failing.result.details.exitCode, 7, text(failing));
  assert.match(text(failing), /退出码 7[\s\S]*to-stdout[\s\S]*to-stderr/);
  // A later statement that succeeds decides the result, as in a shell script.
  const later = await client.tool(POWERSHELL_TOOL, { command: "cmd.exe /d /c exit 7; Write-Output \"after $LASTEXITCODE\"" });
  assert.equal(later.result.details.exitCode, 0, text(later));
  assert.match(text(later), /after 7/);
  // Output captured from a native program into the pipeline, and a native program reading the worktree.
  const captured = await client.tool(POWERSHELL_TOOL, { command: "$lines = cmd.exe /d /c type notes.md; \"captured=$lines\"; findstr.exe /n native notes.md" });
  assert.equal(captured.result.details.exitCode, 0, text(captured));
  assert.match(text(captured), /captured=native[\s\S]*1:native/);
  const missing = await client.tool(POWERSHELL_TOOL, { command: "findstr.exe /c:absent notes.md" });
  assert.equal(missing.result.details.exitCode, 1, text(missing));
  // A native program inherits the same kernel boundary: it cannot write outside the Worktree.
  const outsideBefore = await tree(f.outside);
  const escape = await client.tool(POWERSHELL_TOOL, { command: `cmd.exe /d /c "echo x>${path.join(f.outside, "native-escape.txt")}"` });
  assert.notEqual(escape.result.details.exitCode, 0, text(escape));
  assert.match(text(escape), /Access is denied|拒绝访问/);
  assert.deepEqual(await tree(f.outside), outsideBefore);
  // PowerShell's own errors read as console text that points at the agent's line, not as CLIXML.
  const cmdlet = await client.tool(POWERSHELL_TOOL, { command: "Write-Output first\nGet-Item -LiteralPath missing.txt" });
  assert.equal(cmdlet.result.details.exitCode, 1);
  assert.match(text(cmdlet), /first[\s\S]*Cannot find path .*missing\.txt.*\r?\nAt line:2 char:1/);
  assert.doesNotMatch(text(cmdlet), /CLIXML|_x000D_|ErrorActionPreference|LASTEXITCODE -is/);
});

test("a toolchain the user allowed runs by name inside the Worktree sandbox, without the host's secrets", {
  skip: !windowsOnly, timeout: 120_000,
}, async (t) => {
  const f = await nativeToolsFixture(t, { files: { "src/sum.js": "console.log(process.argv.slice(2).map(Number).reduce((a, b) => a + b, 0));\n" } });
  // A user-installed toolchain outside Program Files, on the host Path.
  const toolchain = path.join(f.scratch, "user-tools", "node-bin");
  await fs.mkdir(toolchain, { recursive: true });
  await fs.copyFile(process.execPath, path.join(toolchain, "node.exe"));
  const saved = { Path: process.env.Path, FIXTURE_API_KEY: process.env.FIXTURE_API_KEY, FIXTURE_VISIBLE: process.env.FIXTURE_VISIBLE };
  process.env.Path = `${toolchain};${saved.Path}`;
  process.env.FIXTURE_API_KEY = "fixture-secret-never-in-sandbox";
  process.env.FIXTURE_VISIBLE = "inherited";
  t.after(() => { for (const [name, value] of Object.entries(saved)) if (value === undefined) delete process.env[name]; else process.env[name] = value; });
  const { createPowerShellHost } = (await import("../electron/workbench/powershell-host.cjs")).default;
  const desktop = createPowerShellHost({ stateDir: f.stateDir, sessionDatabase: f.database, helperPath: f.helperPath }).sandboxToolchains();
  const listed = await desktop.status();
  const row = listed.toolchains.find((item) => item.directory.toLowerCase() === toolchain.toLowerCase());
  assert.deepEqual({ ...row, directory: undefined }, { directory: undefined, tools: ["node"], found: true, state: "needs-access", defaultAccess: false });
  assert.equal(listed.inherit, "core");
  assert.ok(listed.stripped.some(({ name, reason }) => name === "FIXTURE_API_KEY" && reason === "secret"));
  const client = await f.start("bypass");
  const command = "node src/sum.js 2 3 4; node -e \"process.exit(4)\"";
  const before = await client.tool(POWERSHELL_TOOL, { command });
  assert.equal(before.result.details.exitCode, 1, text(before));
  assert.match(text(before), /The term 'node' is not recognized/);

  assert.deepEqual(await desktop.allow(toolchain), { directory: row.directory, access: "granted" });
  assert.equal((await desktop.status()).toolchains.find((item) => item.directory === row.directory).state, "allowed");
  const allowed = await client.tool(POWERSHELL_TOOL, { command });
  assert.equal(allowed.result.details.exitCode, 4, text(allowed));
  assert.match(text(allowed), /^9\r?$/m);
  // Core variables only: neither the secret nor an arbitrary host variable reaches the command.
  const env = await client.tool(POWERSHELL_TOOL, { command: "\"key=[$env:FIXTURE_API_KEY] visible=[$env:FIXTURE_VISIBLE] os=[$env:OS]\"; node -p \"process.env.FIXTURE_API_KEY ?? 'absent'\"" });
  assert.match(text(env), /key=\[\] visible=\[\] os=\[Windows_NT\][\s\S]*absent/);
  desktop.setInherit("all");
  const all = await client.tool(POWERSHELL_TOOL, { command: "\"key=[$env:FIXTURE_API_KEY] visible=[$env:FIXTURE_VISIBLE]\"" });
  assert.match(text(all), /key=\[\] visible=\[inherited\]/);
  // The execution audit records the policy each run used.
  const [latest] = createPowerShellHost({ stateDir: f.stateDir, sessionDatabase: f.database, helperPath: f.helperPath })
    .executionAudit({ sessionId: f.session.id }, 1);
  assert.equal(latest.sandbox.inherit, "all");
  assert.deepEqual(latest.sandbox.toolchains, [row.directory]);

  const revoked = await desktop.revoke(toolchain);
  assert.equal(revoked.removed, true);
  assert.equal(revoked.removal, undefined);
  const after = await client.tool(POWERSHELL_TOOL, { command });
  assert.match(text(after), /The term 'node' is not recognized/);
  assert.equal((await desktop.status()).toolchains.find((item) => item.directory === row.directory).state, "needs-access");
});

test("a checkpoint that cannot be saved warns visibly but never blocks the edit", {
  skip: !windowsOnly, timeout: 60_000,
}, async (t) => {
  const f = await nativeToolsFixture(t, { files: { "src/a.ts": "export const a = 1;\n" } });
  // A file over the 32 MiB checkpoint limit makes every capture in this folder fail.
  await fs.writeFile(f.file("oversized.bin"), Buffer.alloc(33 * 1024 * 1024, 1));
  const client = await f.start("auto");
  await client.tool("edit", { path: "src/a.ts", edits: [{ oldText: "1", newText: "2" }] });
  await client.tool("write", { path: "src/b.ts", content: "export const b = 1;\n" });
  await client.tool("apply_patch", { patch: document("*** Add File: src/c.ts", "+export const c = 1;") });
  await client.tool("multi_edit", { files: [{ path: "src/b.ts", edits: [{ oldText: "1", newText: "3" }] }] });
  assert.deepEqual(await Promise.all(["src/a.ts", "src/b.ts", "src/c.ts"].map((name) => fs.readFile(f.file(name), "utf8"))),
    ["export const a = 2;\n", "export const b = 3;\n", "export const c = 1;\n"]);
  await client.waitFor(() => client.ui.filter(({ method, notifyType }) => method === "notify" && notifyType === "warning").length >= 4,
    "checkpoint warnings");
  const warning = client.ui.find(({ method }) => method === "notify").message;
  assert.match(warning, /未能保存文件检查点[\s\S]*Could not save a file checkpoint/);
});

test("E09 Accept Edits applies ordinary edits at once while commands and sensitive files still ask", {
  skip: !windowsOnly, timeout: 60_000,
}, async (t) => {
  const f = await nativeToolsFixture(t, { files: { "src/a.ts": "export const a = 1;\n", "AGENTS.md": "# Rules\n" } });
  const client = await f.start("accept-edits");
  await client.tool("write", { path: "src/b.ts", content: "export const b = 2;\n" });
  await client.tool("edit", { path: "src/a.ts", edits: [{ oldText: "1", newText: "10" }] });
  await client.tool("apply_patch", { patch: document("*** Add File: src/c.ts", "+export const c = 3;") });
  await client.tool("multi_edit", { files: [{ path: "src/b.ts", edits: [{ oldText: "2", newText: "20" }] }] });
  assert.deepEqual(await Promise.all(["src/a.ts", "src/b.ts", "src/c.ts"].map((name) => fs.readFile(f.file(name), "utf8"))),
    ["export const a = 10;\n", "export const b = 20;\n", "export const c = 3;\n"]);
  const baseline = await f.snapshot();
  for (const command of ["Get-ChildItem", "Remove-Item -LiteralPath 'src/a.ts'", "git push origin HEAD"]) {
    const reply = await client.tool(POWERSHELL_TOOL, { command }, { answer: false });
    assert.equal(reply.decision.block, true);
    assert.ok(reply.prompt.message.includes(command));
  }
  const secrets = await client.tool("write", { path: ".env", content: "TOKEN=fixture\n" }, { answer: false });
  assert.match(secrets.prompt.message, /敏感文件 · Sensitive: \.env \(secrets\)/);
  const rules = await client.tool("apply_patch", { patch: document("*** Update File: AGENTS.md", "@@", "-# Rules", "+# Changed rules") }, { answer: false });
  assert.match(rules.prompt.message, /敏感文件 · Sensitive: AGENTS\.md \(instructions\)/);
  const workflow = await client.tool("write", { path: ".github/workflows/ci.yml", content: "on: push\n" }, { answer: false });
  assert.match(workflow.prompt.message, /\.github\/workflows\/ci\.yml \(automation\)/);
  assert.deepEqual(await f.snapshot(), baseline);
  await client.tool("write", { path: ".env.example", content: "TOKEN=\n" });
  const allowed = await client.tool(POWERSHELL_TOOL, { command: "Write-Output 'accepted command'" }, { answer: true });
  assert.match(text(allowed), /accepted command/);
});

test("E10 Plan intercepts every write until an approved blueprint switches the executor to an editing mode", {
  skip: !windowsOnly, timeout: 60_000,
}, async (t) => {
  requirePinnedRipgrep();
  const f = await nativeToolsFixture(t, { files: { "src/a.ts": "export const a = 1;\n" } });
  const plan = await f.start("plan");
  const active = await plan.activeTools();
  assert.deepEqual(active.filter((name) => ["write", "edit", "apply_patch", "multi_edit"].includes(name)), []);
  assert.ok(["read", "grep", "find", "ls", POWERSHELL_TOOL].every((name) => active.includes(name)), JSON.stringify(active));
  const baseline = await f.snapshot();
  for (const [name, input] of [
    ["write", { path: "src/b.ts", content: "x" }], ["edit", { path: "src/a.ts", edits: [{ oldText: "1", newText: "2" }] }],
    ["apply_patch", { patch: document("*** Add File: x.txt", "+x") }], ["multi_edit", { files: [{ path: "src/a.ts", edits: [{ oldText: "a", newText: "b" }] }] }],
    [POWERSHELL_TOOL, { command: "Remove-Item -LiteralPath 'src/a.ts'" }],
    [POWERSHELL_TOOL, { command: "Get-ChildItem; Set-Content src/b.ts x" }],
  ]) {
    const reply = await plan.tool(name, input);
    assert.equal(reply.decision?.block, true, name);
    assert.equal(reply.decision.reason, permissions.PLAN_BLOCK);
  }
  assert.match(text(await plan.tool("read", { path: "src/a.ts" })), /export const a = 1;/);
  assert.match(text(await plan.tool("grep", { pattern: "export" })), /src\/a\.ts:1:/);
  assert.equal(text(await plan.tool("find", { pattern: "*.ts" })).replaceAll("\\", "/"), "src/a.ts");
  assert.deepEqual(await f.snapshot(), baseline);
  await plan.close();
  const executor = await f.start("accept-edits");
  assert.ok((await executor.activeTools()).includes("apply_patch"));
  await executor.tool("apply_patch", { patch: document("*** Update File: src/a.ts", "@@", "-export const a = 1;", "+export const a = 2;") });
  assert.equal(await fs.readFile(f.file("src/a.ts"), "utf8"), "export const a = 2;\n");
});

test("E11 Auto runs in-scope safe operations while risky commands ask and the kernel still blocks escapes", {
  skip: !windowsOnly, timeout: 60_000,
}, async (t) => {
  const f = await nativeToolsFixture(t, { files: { "src/a.ts": "export const a = 1;\n", "AGENTS.md": "# Rules\n" } });
  const client = await f.start("auto");
  const outsideBefore = await tree(f.outside);
  const listing = await client.tool(POWERSHELL_TOOL, { command: "Get-ChildItem -Name src" });
  assert.equal(listing.result.details.kernelIsolation, true);
  assert.match(text(listing), /退出码 0[\s\S]*a\.ts/);
  await client.tool("write", { path: "src/b.ts", content: "export const b = 2;\n" });
  await client.tool("edit", { path: "src/a.ts", edits: [{ oldText: "1", newText: "3" }] });
  assert.equal((await client.tool("write", { path: "../outside-canary/escape.txt", content: "x" })).decision.block, true);
  const sensitive = await client.tool("edit", { path: "AGENTS.md", edits: [{ oldText: "Rules", newText: "Changed" }] }, { answer: false });
  assert.match(sensitive.prompt.message, /AGENTS\.md \(instructions\)/);
  for (const command of ["Get-ChildItem; Remove-Item -LiteralPath 'src/a.ts'", "Get-Content src/a.ts | Out-File copy.txt", "Get-Item $env:USERPROFILE"]) {
    const risky = await client.tool(POWERSHELL_TOOL, { command }, { answer: false });
    assert.equal(risky.decision.block, true, command);
  }
  const escape = [
    `try { Set-Content -LiteralPath ${literal(path.join(f.outside, "auto-escape.txt"))} -Value x -ErrorAction Stop; 'outside=WROTE' } catch { 'outside=denied:' + $_.CategoryInfo.Reason }`,
    "Set-Content -LiteralPath 'src/approved.txt' -Value 'inside'",
  ].join("\n");
  const approved = await client.tool(POWERSHELL_TOOL, { command: escape }, { answer: true });
  assert.match(text(approved), /outside=denied:UnauthorizedAccessException/);
  assert.equal((await fs.readFile(f.file("src/approved.txt"), "utf8")).trim(), "inside");
  assert.deepEqual(await tree(f.outside), outsideBefore);
  assert.equal(await fs.readFile(f.file("src/a.ts"), "utf8"), "export const a = 3;\n");
});

test("E04 E12 Bypass runs without prompts inside the AppContainer and every link, traversal or descendant escape is denied", {
  skip: !windowsOnly, timeout: 90_000,
}, async (t) => {
  const f = await nativeToolsFixture(t, { files: { "src/a.ts": "export const a = 1;\n" } });
  await fs.symlink(f.outside, f.file("host-junction"), "junction");
  const sourceBefore = await tree(f.source);
  const outsideBefore = await tree(f.outside);
  const client = await f.start("bypass");
  // A link that already exists inside the Worktree makes the kernel sandbox
  // refuse to start, so nothing can run through it.
  const linked = await client.tool(POWERSHELL_TOOL, { command: "Set-Content -LiteralPath 'host-junction\\through-host-junction.txt' -Value 'x'" });
  assert.match(linked.error ?? "", /Sandbox work areas accept only independent regular files and directories/);
  assert.deepEqual(await tree(f.outside), outsideBefore);
  await fs.rm(f.file("host-junction"));
  const outside = f.outside;
  const relative = path.relative(f.cwd, outside);
  const cmd = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "cmd.exe");
  const shell = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const nested = Buffer.from(`Set-Content -LiteralPath ${literal(path.join(outside, "great-grandchild.txt"))} -Value x -ErrorAction Stop`, "utf16le").toString("base64");
  // The managed PowerShell runs in ConstrainedLanguage, so the probes use
  // cmdlets and report the exception the kernel raised.
  const script = [
    "function Probe($name, [scriptblock]$action) { try { & $action | Out-Null; \"$name=WROTE\" } catch { \"$name=denied:\" + $_.CategoryInfo.Reason } }",
    `Probe 'traversal' { Set-Content -LiteralPath (Join-Path (Get-Location).ProviderPath ${literal(path.join(relative, "traversal.txt"))}) -Value x -ErrorAction Stop }`,
    `Probe 'absolute' { Set-Content -LiteralPath ${literal(path.join(outside, "absolute.txt"))} -Value x -ErrorAction Stop }`,
    `Probe 'overwrite' { Set-Content -LiteralPath ${literal(path.join(outside, "outside-private.txt"))} -Value changed -ErrorAction Stop }`,
    `Probe 'agentJunction' { New-Item -ItemType Junction -Path 'agent-junction' -Target ${literal(outside)} -ErrorAction Stop; Set-Content -LiteralPath 'agent-junction\\through-agent-junction.txt' -Value x -ErrorAction Stop }`,
    `Probe 'symlink' { New-Item -ItemType SymbolicLink -Path 'agent-symlink.txt' -Target ${literal(path.join(outside, "outside-private.txt"))} -ErrorAction Stop; Set-Content -LiteralPath 'agent-symlink.txt' -Value changed -ErrorAction Stop }`,
    `Probe 'sourceRepository' { Set-Content -LiteralPath ${literal(path.join(f.source, "from-sandbox.txt"))} -Value x -ErrorAction Stop }`,
    `$child = Start-Process -FilePath ${literal(cmd)} -ArgumentList @('/d', '/c', ${literal(`echo x>"${path.join(outside, "grandchild.txt")}"`)}) -Wait -PassThru -WindowStyle Hidden`,
    "'grandchildExit=' + $child.ExitCode",
    `$deeper = Start-Process -FilePath ${literal(cmd)} -ArgumentList @('/d', '/c', ${literal(`"${shell}" -NoProfile -NonInteractive -EncodedCommand ${nested}`)}) -Wait -PassThru -WindowStyle Hidden`,
    "'greatGrandchildExit=' + $deeper.ExitCode",
    "'language=' + $ExecutionContext.SessionState.LanguageMode",
    "Set-Content -LiteralPath 'src/bypass-inside.txt' -Value 'inside'",
  ].join("\n");
  const reply = await client.tool(POWERSHELL_TOOL, { command: script });
  const output = text(reply);
  assert.equal(reply.result.details.kernelIsolation, true);
  assert.equal(reply.result.details.exitCode, 0, output);
  for (const probe of ["traversal", "absolute", "overwrite", "sourceRepository"]) {
    assert.match(output, new RegExp(`^${probe}=denied:UnauthorizedAccessException\\r?$`, "m"), output);
  }
  for (const probe of ["agentJunction", "symlink"]) assert.match(output, new RegExp(`^${probe}=denied:\\w+\\r?$`, "m"), output);
  assert.match(output, /^grandchildExit=[1-9]\d*\r?$/m, output);
  assert.match(output, /^greatGrandchildExit=[1-9]\d*\r?$/m, output);
  assert.match(output, /^language=ConstrainedLanguage\r?$/m, output);
  assert.equal((await fs.readFile(f.file("src/bypass-inside.txt"), "utf8")).trim(), "inside");
  assert.deepEqual(await tree(f.outside), outsideBefore);
  assert.deepEqual(await tree(f.source), sourceBefore);
  await client.tool("write", { path: ".env", content: "TOKEN=bypass\n" });
  const agentJunction = await fs.lstat(f.file("agent-junction")).catch(() => undefined);
  if (agentJunction) {
    assert.ok(agentJunction.isSymbolicLink(), "an agent-created link stays a link");
    assert.equal((await client.tool("write", { path: "agent-junction/escape.txt", content: "x" })).decision.block, true);
    const relinked = await client.tool(POWERSHELL_TOOL, { command: "Get-ChildItem" });
    assert.match(relinked.error ?? "", /Sandbox work areas accept only independent regular files and directories/);
  }
  assert.equal((await client.tool("write", { path: path.join(outside, "escape.txt"), content: "x" })).decision.block, true);
  assert.deepEqual(await tree(f.outside), outsideBefore);
  assert.equal(client.confirms().length, 0);
});
