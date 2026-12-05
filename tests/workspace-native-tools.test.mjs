import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import textTools from "../electron/workspace/text-tools.cjs";
import diffModule from "../electron/workspace/unified-diff.cjs";
import searchTools from "../electron/workspace/search-tools.cjs";
import searchModule from "../electron/workspace/workspace-search.cjs";
import permissions from "../electron/workbench/permissions.cjs";

const exec = promisify(execFile);
const { readRange, longLinePage, assertEditableText, writeFailure, lineEnding, READ_MAX_BYTES } = textTools;
const { unifiedDiff, editScript } = diffModule;
const { grepWorkspace } = searchModule;
const projectRoot = fileURLToPath(new URL("..", import.meta.url));
const windowsOnly = process.platform === "win32" && process.arch === "x64";
const sha = (data) => createHash("sha256").update(data).digest("hex");

// The workbench grep tool and Pi's own grep/find require the pinned builds in
// electron/workspace/search-tools.lock.json. Fail with the remedy instead of an
// empty search result when the developer environment lacks them.
function pinnedSearchTool(name) {
  const found = searchTools.resolveSearchToolSync(name);
  if (!found) {
    const spec = searchTools.searchToolSpec(name);
    assert.fail(`Precondition failed: no verified ${spec.name} ${spec.version} (${spec.file}, ${spec.size} bytes, SHA-256 ${spec.sha256}) ` +
      `was found in resources/search-tools, PI_CODING_AGENT_DIR/bin or PATH. Run "npm run prepare:search-tools" ` +
      `(it copies a verified local copy, for example from %USERPROFILE%\\.pi\\agent\\bin), then rerun the tests.`);
  }
  return found;
}

async function scratch(t, prefix) {
  const base = await fs.realpath(os.tmpdir());
  const directory = await fs.mkdtemp(path.join(base, prefix));
  t.after(async () => {
    const real = await fs.realpath(directory);
    assert.equal(path.dirname(real).toLowerCase(), base.toLowerCase());
    assert.ok(path.basename(real).startsWith(prefix));
    await fs.rm(real, { recursive: true, force: true });
  });
  return directory;
}

async function git(cwd, ...args) {
  return exec("git", ["-C", cwd, ...args], {
    windowsHide: true, maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" },
  });
}

test("read ranges describe the exact paged window and pages reassemble the decoded file", () => {
  const lines = Array.from({ length: 2600 }, (_, index) => `${index + 1}\t行 ${index + 1} 🧭${index % 7 === 0 ? "\r" : ""}`);
  const data = Buffer.from("\ufeff" + lines.join("\n") + "\n", "utf8");
  const whole = readRange({ data, path: "big.txt" });
  assert.equal(whole.totalLines, 2601);
  assert.equal(whole.startLine, 1);
  assert.equal(whole.endLine, 2601);
  assert.equal(whole.complete, true);
  assert.equal(whole.bom, true);
  assert.equal(whole.utf8, true);
  assert.equal(whole.lineEnding, "mixed");
  assert.equal(whole.sha256, sha(data));
  const truncated = readRange({ data, path: "big.txt", truncation: { truncated: true, outputLines: 2000 } });
  assert.deepEqual([truncated.startLine, truncated.endLine, truncated.nextOffset, truncated.complete], [1, 2000, 2001, false]);
  const limited = readRange({ data, path: "big.txt", offset: 2590, limit: 50 });
  assert.deepEqual([limited.startLine, limited.endLine, limited.nextOffset], [2590, 2601, null]);
  const fractional = readRange({ data, path: "big.txt", offset: 3.9, limit: 2.5 });
  assert.deepEqual([fractional.startLine, fractional.endLine], [3, 4]);
  assert.deepEqual([readRange({ data, path: "big.txt", offset: -4 }).startLine, readRange({ data, path: "big.txt", offset: 0 }).startLine], [1, 1]);
  assert.equal(readRange({ data: Buffer.from("a\r\nb\r\n"), path: "crlf" }).lineEnding, "crlf");
  assert.equal(readRange({ data: Buffer.from([0x61, 0xff, 0x62]), path: "binary" }).utf8, false);
});

test("an over-long line is paged on a UTF-8 boundary instead of pointing at an unavailable shell", () => {
  const line = "界".repeat(READ_MAX_BYTES);
  const data = Buffer.from(`${line}\nnext\n`, "utf8");
  const page = longLinePage({ data, startLine: 1, totalLines: 3 });
  const shown = page.slice(0, page.indexOf("\n\n[Line 1"));
  assert.ok(Buffer.byteLength(shown, "utf8") <= READ_MAX_BYTES);
  assert.ok(line.startsWith(shown));
  assert.equal(shown.length % 1, 0);
  assert.doesNotMatch(page, /\ufffd|bash|sed/);
  assert.match(page, /Continue with offset=2\./);
});

test("edit refuses files whose untouched bytes would change and explains write failures in both languages", () => {
  assert.doesNotThrow(() => assertEditableText(Buffer.from("\ufeffa\r\nb\r\n"), "bom-crlf.txt"));
  assert.doesNotThrow(() => assertEditableText(Buffer.from("one line"), "single.txt"));
  assert.throws(() => assertEditableText(Buffer.from([0xc4, 0xe3, 0xba, 0xc3, 0x0a]), "gbk.txt"), /不是 UTF-8.*not UTF-8 text.*gbk\.txt/s);
  assert.throws(() => assertEditableText(Buffer.from("a\0b"), "nul.bin"), /not UTF-8 text/);
  assert.throws(() => assertEditableText(Buffer.from("a\r\nb\nc\r\n"), "mixed.txt"), /混用换行符.*mixes line endings.*apply_patch or multi_edit/s);
  assert.throws(() => assertEditableText(Buffer.from("a\rb\r"), "classic-mac.txt"), /mixes line endings/);
  assert.equal(lineEnding("a\nb"), "lf");
  assert.equal(lineEnding("ab"), "none");
  for (const code of ["EPERM", "EACCES", "EBUSY", "EROFS", "EISDIR", "ENOTDIR", "ENOSPC"]) {
    const wrapped = writeFailure(Object.assign(new Error("raw"), { code }), "src/a.ts");
    assert.equal(wrapped.code, code);
    assert.match(wrapped.message, new RegExp(`无法写入 src/a\\.ts：.*（${code}） · Cannot write src/a\\.ts: .* \\(${code}\\)`));
  }
  const other = new Error("other");
  assert.equal(writeFailure(other, "x"), other);
});

test("unified diffs of real edits are accepted by git apply and reproduce every byte", { timeout: 60_000 }, async (t) => {
  const root = await scratch(t, "beichen-diff-check-");
  const before = path.join(root, "before");
  const after = path.join(root, "after");
  const many = Array.from({ length: 120 }, (_, index) => `line ${index}`);
  const cases = [
    { action: "update", path: "crlf.txt", before: "\ufeffhead\r\nkeep\r\nold\r\ntail", after: "\ufeffhead\r\nkeep\r\nnew\r\nadded\r\ntail" },
    { action: "update", path: "newline.txt", before: "a\nb", after: "a\nb\n" },
    { action: "update", path: "many lines.txt", before: many.join("\n") + "\n",
      after: many.map((line, index) => index % 40 === 5 ? `${line} changed` : line).filter((_, index) => index !== 90).join("\n") + "\n" },
    { action: "add", path: "nested/中文 文件.md", after: "# 标题\n内容 🧭\n" },
    { action: "add", path: "empty.txt", after: "" },
    { action: "delete", path: "gone.txt", before: "x\ny\n" },
    { action: "move", from: "old name.txt", path: "renamed/new name.txt", before: "same\n", after: "same\n" },
    { action: "move", from: "edit-move.txt", path: "moved.txt", before: "one\ntwo\nthree\n", after: "one\n2\nthree\n" },
  ];
  await git(root, "init", "-q", "before");
  for (const item of cases) {
    if (item.before === undefined) continue;
    const file = path.join(before, item.from ?? item.path);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, item.before);
  }
  await fs.cp(before, after, { recursive: true });
  await fs.rm(path.join(after, ".git"), { recursive: true, force: true });
  for (const item of cases) {
    if (item.from) await fs.rm(path.join(after, item.from));
    if (item.action === "delete") await fs.rm(path.join(after, item.path));
    else {
      await fs.mkdir(path.dirname(path.join(after, item.path)), { recursive: true });
      await fs.writeFile(path.join(after, item.path), item.after);
    }
  }
  const { diff, files } = unifiedDiff(cases.map((item) => ({ ...item,
    before: item.before === undefined ? undefined : Buffer.from(item.before), after: item.after === undefined ? undefined : Buffer.from(item.after) })));
  assert.deepEqual(files.map(({ action, path: file }) => `${action}:${file}`), cases.map(({ action, path: file }) => `${action}:${file}`));
  assert.deepEqual(files.find((file) => file.path === "crlf.txt"), { action: "update", path: "crlf.txt", additions: 2, deletions: 1 });
  assert.deepEqual(files.find((file) => file.path === "many lines.txt"), { action: "update", path: "many lines.txt", additions: 3, deletions: 4 });
  const patchFile = path.join(root, "tool.diff");
  await fs.writeFile(patchFile, diff);
  await git(before, "apply", "--check", "--whitespace=nowarn", patchFile);
  await git(before, "apply", "--whitespace=nowarn", patchFile);
  for (const item of cases) {
    if (item.action === "delete") await assert.rejects(fs.lstat(path.join(before, item.path)), { code: "ENOENT" });
    else assert.equal(sha(await fs.readFile(path.join(before, item.path))), sha(Buffer.from(item.after)), item.path);
    if (item.from) await assert.rejects(fs.lstat(path.join(before, item.from)), { code: "ENOENT" });
  }
  const binary = unifiedDiff([{ action: "update", path: "image.bin", before: Buffer.from([0, 1, 2]), after: Buffer.from([0, 1, 3]) }]);
  assert.deepEqual(binary.files, [{ action: "update", path: "image.bin", additions: 0, deletions: 0, binary: true }]);
  assert.match(binary.diff, /^Binary files a\/image\.bin and b\/image\.bin differ$/m);
  assert.match(unifiedDiff([{ action: "add", path: "tab\tname", after: Buffer.from("x\n") }]).diff, /^diff --git "a\/tab\\tname" "b\/tab\\tname"$/m);
  assert.deepEqual(editScript(["a", "b"], ["a", "b"]), [[" ", "a"], [" ", "b"]]);
});

test("the pinned search tools resolve only exact builds and reach Pi child processes first on PATH", { skip: !windowsOnly, timeout: 30_000 }, async (t) => {
  const rg = pinnedSearchTool("rg");
  const fd = pinnedSearchTool("fd");
  assert.equal(rg.version, "15.2.0");
  assert.equal(fd.version, "10.5.0");
  const root = await scratch(t, "beichen-search-tools-");
  const tampered = path.join(root, "tampered");
  const shortened = path.join(root, "shortened");
  const verified = path.join(root, "verified");
  await Promise.all([tampered, shortened, verified].map((directory) => fs.mkdir(directory)));
  const original = await fs.readFile(rg.path);
  const changed = Buffer.from(original);
  changed[changed.length - 1] ^= 0xff;
  await fs.writeFile(path.join(tampered, "rg.exe"), changed);
  await fs.writeFile(path.join(shortened, "rg.exe"), original.subarray(1));
  await fs.copyFile(rg.path, path.join(verified, "rg.exe"));
  await fs.copyFile(fd.path, path.join(verified, "fd.exe"));
  assert.equal(await searchTools.verifySearchTool("rg", path.join(tampered, "rg.exe")), undefined);
  assert.equal(searchTools.verifySearchToolSync("rg", path.join(tampered, "rg.exe")), undefined);
  assert.equal(await searchTools.verifySearchTool("rg", path.join(shortened, "rg.exe")), undefined);
  assert.equal(await searchTools.verifySearchTool("rg", path.join(verified, "rg.exe"), { exclude: [root] }), undefined);
  assert.equal((await searchTools.resolveSearchTool("rg", { directories: [tampered, shortened, verified] }))?.directory, verified);
  assert.equal(await searchTools.resolveSearchTool("rg", { directories: [tampered, shortened] }), undefined);
  assert.match(searchTools.searchToolUnavailableMessage("rg"), /固定版本的 ripgrep 15\.2\.0.*pinned ripgrep 15\.2\.0.*prepare:search-tools/s);
  assert.throws(() => searchTools.searchToolSpec("bash"), /Unknown search tool/);

  const packaged = searchTools.searchToolDirectories({ env: {}, moduleDirectory: path.join(root, "resources", "app.asar.unpacked", "electron", "workspace") });
  assert.deepEqual(packaged, [path.join(root, "resources", "search-tools")]);
  const checkout = searchTools.searchToolDirectories({ env: { PI_CODING_AGENT_DIR: path.join(root, "agent"), Path: `${tampered};relative` },
    moduleDirectory: path.join(projectRoot, "electron", "workspace") });
  assert.deepEqual(checkout, [path.join(projectRoot, "resources", "search-tools"), path.join(root, "agent", "bin"), tampered]);

  const systemOnly = path.join(process.env.SystemRoot || "C:\\Windows", "System32");
  const env = searchTools.searchToolsEnvironment({ Path: `${systemOnly};${verified}`, PI_OFFLINE: "1" }, { directories: [tampered, verified] });
  assert.equal(env.Path, `${verified};${systemOnly}`);
  assert.equal(env[searchTools.SEARCH_TOOLS_ENV], verified);
  assert.deepEqual(searchTools.searchToolsEnvironment({ Path: systemOnly }, { directories: [tampered] }), { Path: systemOnly });
  assert.deepEqual(searchTools.searchToolsEnvironment({ Path: systemOnly }, { directories: [verified], exclude: [root] }), { Path: systemOnly });

  // Pi's own grep and find with an empty agent directory, offline, and no
  // search tools on PATH: they fail without the workbench environment and run
  // the pinned builds with it.
  const workspace = path.join(root, "workspace");
  const agent = path.join(root, "empty-agent");
  await fs.mkdir(path.join(workspace, "src"), { recursive: true });
  await fs.mkdir(agent);
  await fs.writeFile(path.join(workspace, "src", "needle.ts"), "export const marker = 'PINNED_TOOL_MARKER';\n");
  const probe = path.join(root, "pi-builtin-probe.mjs");
  await fs.writeFile(probe, [
    "const sdk = await import(process.env.BEICHEN_PROBE_SDK);",
    "const cwd = process.env.BEICHEN_PROBE_CWD;",
    "const run = async (tool, input) => { try { return (await tool.execute('probe', input)).content[0].text; } catch (error) { return 'ERROR ' + error.message; } };",
    "const grep = await run(sdk.createGrepToolDefinition(cwd), { pattern: 'PINNED_TOOL_MARKER' });",
    "const find = await run(sdk.createFindToolDefinition(cwd), { pattern: '*.ts' });",
    "process.stdout.write(JSON.stringify({ grep, find }));",
  ].join("\n"));
  const sdk = pathToFileURL(path.join(projectRoot, "node_modules", "@earendil-works", "pi-coding-agent", "dist", "bundle", "index.js")).href;
  const base = { SystemRoot: process.env.SystemRoot, Path: systemOnly, PI_OFFLINE: "1", PI_CODING_AGENT_DIR: agent,
    BEICHEN_PROBE_SDK: sdk, BEICHEN_PROBE_CWD: workspace };
  const probeRun = async (env) => JSON.parse((await exec(process.execPath, [probe], { cwd: workspace, env, windowsHide: true, timeout: 20_000 })).stdout);
  const without = await probeRun(base);
  assert.match(without.grep, /^ERROR ripgrep \(rg\) is not available/);
  assert.match(without.find, /^ERROR fd is not available/);
  const pinned = await probeRun(searchTools.searchToolsEnvironment(base, { directories: [verified] }));
  assert.match(pinned.grep, /needle\.ts:1: export const marker = 'PINNED_TOOL_MARKER';/);
  assert.equal(pinned.find.replaceAll("\\", "/"), "src/needle.ts");
  await assert.rejects(fs.readdir(path.join(agent, "bin")), { code: "ENOENT" });
});

test("workspace grep returns exact file, line and UTF-16 ranges and never leaves the workspace", { skip: !windowsOnly, timeout: 30_000 }, async (t) => {
  const rg = pinnedSearchTool("rg");
  const root = await scratch(t, "beichen-grep-unit-");
  const cwd = path.join(root, "workspace");
  const outside = path.join(root, "outside");
  await fs.mkdir(path.join(cwd, "src", "deep"), { recursive: true });
  await fs.mkdir(outside);
  await fs.writeFile(path.join(cwd, "src", "a.ts"), "const 名字 = 'Needle';\r\nneedle needle\r\nnone\r\n");
  await fs.writeFile(path.join(cwd, "src", "deep", "b.md"), "intro\n🧭 Needle here\nafter\n");
  await fs.writeFile(path.join(cwd, "src", "c.txt"), "NEEDLE upper\n");
  await fs.writeFile(path.join(outside, "secret.txt"), "Needle outside\n");
  await fs.writeFile(path.join(cwd, "linked-source.txt"), "Needle via hard link\n");
  await fs.link(path.join(cwd, "linked-source.txt"), path.join(outside, "hardlink.txt"));
  await fs.symlink(outside, path.join(cwd, "outside-link"), "junction");
  const grep = (input, target) => grepWorkspace({ cwd, target, rg: rg.path, input });

  const exact = await grep({ pattern: "Needle" });
  assert.deepEqual(exact.details.matches, [
    { path: "src/a.ts", line: 1, column: 13, ranges: [[13, 19]] },
    { path: "src/deep/b.md", line: 2, column: 4, ranges: [[4, 10]] },
  ]);
  assert.equal(exact.details.excludedFiles, 1);
  assert.equal(exact.content[0].text, [
    "src/a.ts:1: const 名字 = 'Needle';",
    "src/deep/b.md:2: 🧭 Needle here",
    "", "[Skipped 1 linked or shared file(s) at the workspace boundary]",
  ].join("\n"));
  const source = await fs.readFile(path.join(cwd, "src", "deep", "b.md"), "utf8");
  const [[start, end]] = exact.details.matches[1].ranges;
  assert.equal(source.split("\n")[1].slice(start - 1, end - 1), "Needle");

  const folded = await grep({ pattern: "needle", ignoreCase: true, glob: "*.ts" });
  assert.deepEqual(folded.details.matches.map(({ line, ranges }) => [line, ranges]), [[1, [[13, 19]]], [2, [[1, 7], [8, 14]]]]);
  const literal = await grep({ pattern: "'Needle'", literal: true, context: 1 }, "src");
  assert.equal(literal.content[0].text, "a.ts:1: const 名字 = 'Needle';\na.ts-2- needle needle");
  const single = await grep({ pattern: "upper" }, "src/c.txt");
  assert.equal(single.content[0].text, "c.txt:1: NEEDLE upper");
  const limited = await grep({ pattern: "e", limit: 2 });
  assert.equal(limited.details.matchLimitReached, 2);
  assert.deepEqual(limited.details.matches.map(({ path: file, line }) => `${file}:${line}`), ["src/a.ts:1", "src/a.ts:2"]);
  assert.match(limited.content[0].text, /2 matches limit reached/);
  for (let attempt = 0; attempt < 3; attempt++) {
    const windowed = await grep({ pattern: "名字|needle", limit: 1, context: 1 });
    assert.equal(windowed.content[0].text.split("\n\n")[0], "src/a.ts:1: const 名字 = 'Needle';");
    const trailing = await grep({ pattern: "intro", limit: 1, context: 1 });
    assert.equal(trailing.content[0].text.split("\n\n")[0], "src/deep/b.md:1: intro\nsrc/deep/b.md-2- 🧭 Needle here");
  }
  const none = await grep({ pattern: "absent-token" });
  assert.equal(none.content[0].text, "No matches found");
  await assert.rejects(grep({ pattern: "(" }), /regex parse error/);
  await assert.rejects(grep({ pattern: "Needle" }, "../outside"), /outside the workspace/);
  await assert.rejects(grep({ pattern: "Needle" }, "outside-link"), /Unsafe workspace any/);
  await assert.rejects(grep({ pattern: "" }), /Invalid search pattern/);
  await assert.rejects(grep({ pattern: "x", limit: Number.NaN }), /Invalid numeric search option/);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(grepWorkspace({ cwd, rg: rg.path, input: { pattern: "Needle" }, signal: controller.signal }), /aborted/i);
});

test("workspace glob matching is case-insensitive on Windows, ordered and bounded by real links", { skip: !windowsOnly }, async (t) => {
  const root = await scratch(t, "beichen-glob-unit-");
  const cwd = path.join(root, "workspace");
  const outside = path.join(root, "outside");
  for (const directory of ["src/Deep", "node_modules/pkg", "docs"]) await fs.mkdir(path.join(cwd, directory), { recursive: true });
  await fs.mkdir(outside);
  for (const file of ["src/Index.TS", "src/b.ts", "src/Deep/c.ts", "node_modules/pkg/x.ts", "docs/readme.md", "top.ts"]) {
    await fs.writeFile(path.join(cwd, file), file);
  }
  await fs.writeFile(path.join(outside, "outside.ts"), "outside");
  await fs.symlink(outside, path.join(cwd, "outside-link"), "junction");
  await fs.link(path.join(cwd, "top.ts"), path.join(outside, "top-link.ts"));
  assert.deepEqual(await permissions.findInWorkspace("**/*.ts", cwd, { limit: 100 }), ["src/Deep/c.ts", "src/Index.TS", "src/b.ts"]);
  assert.deepEqual(await permissions.findInWorkspace("*.TS", cwd, { limit: 100 }), ["src/Deep/c.ts", "src/Index.TS", "src/b.ts"]);
  assert.deepEqual(await permissions.findInWorkspace("SRC/*.ts", cwd, { limit: 100 }), ["src/Index.TS", "src/b.ts"]);
  assert.deepEqual(await permissions.findInWorkspace("**/*.ts", cwd, { limit: 2 }), ["src/Index.TS", "src/b.ts"]);
  await assert.rejects(permissions.findInWorkspace("C:\\*.ts", cwd, { limit: 2 }), /workspace-relative glob/);

  // With the pinned ripgrep the enumeration also honors .gitignore, and hidden
  // files match like they do for grep.
  const rg = pinnedSearchTool("rg");
  await exec("git", ["-C", cwd, "init", "-q"], { windowsHide: true });
  await fs.mkdir(path.join(cwd, ".github"), { recursive: true });
  await fs.mkdir(path.join(cwd, "build"), { recursive: true });
  await fs.writeFile(path.join(cwd, ".github", "check.ts"), "hidden");
  await fs.writeFile(path.join(cwd, "build", "out.ts"), "ignored");
  await fs.writeFile(path.join(cwd, ".gitignore"), "build/\n");
  assert.deepEqual(await permissions.findInWorkspace("**/*.ts", cwd, { limit: 100 }),
    [".github/check.ts", "build/out.ts", "src/Deep/c.ts", "src/Index.TS", "src/b.ts"]);
  assert.deepEqual(await permissions.findInWorkspace("**/*.ts", cwd, { limit: 100 }, undefined, rg.path),
    [".github/check.ts", "src/Deep/c.ts", "src/Index.TS", "src/b.ts"]);
  assert.deepEqual(await permissions.findInWorkspace("*.ts", cwd, { limit: 2 }, undefined, rg.path), [".github/check.ts", "src/Deep/c.ts"]);
  assert.deepEqual(await permissions.findInWorkspace("{src,docs}/*.{TS,md}", cwd, { limit: 100 }, undefined, rg.path),
    ["docs/readme.md", "src/Index.TS", "src/b.ts"]);
});

test("permission modes classify every native tool, sensitive edit and shell command consistently", () => {
  const { permissionFor, sensitiveEditReason, sensitiveEdits, POWERSHELL_TOOL } = permissions;
  const patch = (file) => `*** Begin Patch\n*** Add File: ${file}\n+x\n*** End Patch`;
  const edits = [["write", { path: "src/a.ts", content: "x" }], ["edit", { path: "src/a.ts", edits: [] }],
    ["apply_patch", { patch: patch("src/a.ts") }], ["multi_edit", { files: [{ path: "src/a.ts", edits: [] }] }]];
  const reads = [["read", { path: "a" }], ["grep", { pattern: "a" }], ["find", { pattern: "*" }], ["ls", {}]];
  const expected = {
    manual: { edit: "confirm", read: "confirm", safeShell: "confirm", riskyShell: "confirm", sensitive: "confirm" },
    "accept-edits": { edit: "allow", read: "allow", safeShell: "confirm", riskyShell: "confirm", sensitive: "confirm" },
    plan: { edit: "deny", read: "allow", safeShell: "allow", riskyShell: "deny", sensitive: "deny" },
    auto: { edit: "allow", read: "allow", safeShell: "allow", riskyShell: "confirm", sensitive: "confirm" },
    bypass: { edit: "allow", read: "allow", safeShell: "allow", riskyShell: "allow", sensitive: "allow" },
  };
  for (const [mode, decision] of Object.entries(expected)) {
    for (const [tool, input] of edits) assert.equal(permissionFor(mode, tool, input), decision.edit, `${mode} ${tool}`);
    for (const [tool, input] of reads) assert.equal(permissionFor(mode, tool, input), decision.read, `${mode} ${tool}`);
    assert.equal(permissionFor(mode, POWERSHELL_TOOL, { command: "Get-ChildItem -Recurse src" }), decision.safeShell, mode);
    assert.equal(permissionFor(mode, POWERSHELL_TOOL, { command: "Remove-Item -Recurse src" }), decision.riskyShell, mode);
    assert.equal(permissionFor(mode, "write", { path: ".env", content: "TOKEN=x" }), decision.sensitive, mode);
    assert.equal(permissionFor(mode, "apply_patch", { patch: patch(".github/workflows/ci.yml") }), decision.sensitive, mode);
    assert.equal(permissionFor(mode, "bash", { command: "ls" }), "deny");
  }
  for (const command of ["Get-ChildItem; Remove-Item x", "Get-Content a | Out-File b", "Get-Item $env:USERPROFILE", "Get-Content (Invoke-Expression x)",
    "Get-ChildItem\nRemove-Item x", "Get-ChildItem > out.txt", "iex 'x'"]) {
    assert.equal(permissionFor("auto", POWERSHELL_TOOL, { command }), "confirm", command);
    assert.equal(permissionFor("plan", POWERSHELL_TOOL, { command }), "deny", command);
  }
  assert.deepEqual([".env", ".env.local", "config/.ENV.production", ".env.example", "AGENTS.md", "docs/CLAUDE.md", ".npmrc",
    ".github/workflows/ci.yml", ".github/workflows", ".github/CODEOWNERS", ".vscode/settings.json", ".claude/settings.json", "src/app.ts",
    "env.ts", ".pi/agent/models.json"].map(sensitiveEditReason),
  ["secrets", "secrets", "secrets", undefined, "instructions", "instructions", "configuration", "automation", undefined, undefined,
    "configuration", "configuration", undefined, undefined, "configuration"]);
  assert.deepEqual(sensitiveEdits("apply_patch", { patch: "*** Begin Patch\n*** Update File: a.txt\n*** Move to: .env\n@@\n-a\n+b\n*** End Patch" }),
    [{ path: ".env", reason: "secrets" }]);
  assert.deepEqual(sensitiveEdits("apply_patch", { patch: "not a patch" }), []);
  // Lockfiles, CI definitions outside .github and tool wiring keep asking in Accept Edits and Auto.
  assert.deepEqual(["package-lock.json", "web/pnpm-lock.yaml", "Cargo.lock", "go.sum", ".gitlab-ci.yml", "ci/Jenkinsfile",
    ".circleci/config.yml", ".gitattributes", ".envrc", ".mcp.json", ".idea/workspace.xml", ".devcontainer/devcontainer.json", "src/lock.ts"]
    .map(sensitiveEditReason),
  ["dependencies", "dependencies", "dependencies", "dependencies", "automation", "automation", "automation", "configuration",
    "configuration", "configuration", "configuration", "configuration", undefined]);
  for (const mode of ["accept-edits", "auto"]) assert.equal(permissionFor(mode, "write", { path: "yarn.lock", content: "x" }), "confirm");
  // Absolute targets are classified by their place inside the session directory, not by folders above it.
  const nested = path.join(os.tmpdir(), ".vscode", "project");
  assert.deepEqual(sensitiveEdits("write", { path: path.join(nested, "src", "a.ts") }, nested), []);
  assert.equal(permissionFor("auto", "write", { path: path.join(nested, "src", "a.ts"), content: "x" }, nested), "allow");
  assert.deepEqual(sensitiveEdits("write", { path: path.join(nested, ".vscode", "tasks.json") }, nested),
    [{ path: path.join(nested, ".vscode", "tasks.json"), reason: "configuration" }]);
  assert.equal(permissionFor("accept-edits", "edit", { path: path.join(nested, "AGENTS.md"), edits: [] }, nested), "confirm");
  assert.deepEqual(sensitiveEdits("multi_edit", { files: [{ path: "AGENTS.md" }, { path: "src/a.ts" }] }), [{ path: "AGENTS.md", reason: "instructions" }]);
  assert.match(permissions.PLAN_BLOCK, /Plan 模式.*Plan mode is read-only/s);
  assert.match(permissions.MODE_BLOCK, /当前权限模式.*permission mode/s);
});
