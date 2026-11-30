import assert from "node:assert/strict";
import { execFile, spawn, spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { WorkspaceIndex } from "../electron/indexing/workspace-index.cjs";
import { registerWorkspaceIndexIpc } from "../electron/indexing/ipc.cjs";
import { withWorkspaceReferences } from "../electron/indexing/prompt.cjs";

const execute = promisify(execFile);

async function git(cwd, ...args) {
  const result = await execute("git", ["-C", cwd, ...args], { windowsHide: true,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" } });
  return result.stdout.trimEnd();
}

async function write(root, name, source) {
  const file = path.join(root, name);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, source);
}

async function fixture(t, useGit = true) {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "beichen-workspace-index-"));
  const project = path.join(root, "project");
  const outside = path.join(root, "outside");
  const app = path.join(root, "app", "index.sqlite");
  await Promise.all([project, outside].map((dir) => fs.mkdir(dir)));
  const instances = [];
  t.after(async () => {
    for (const index of instances.reverse()) await index.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  if (useGit) await git(project, "init", "-b", "main");
  return { root, project, outside, app, index(options = {}) {
    const instance = new WorkspaceIndex({ databasePath: app, ...options });
    instances.push(instance);
    return instance;
  } };
}

async function eventually(check) {
  const expires = Date.now() + 7500;
  do {
    const value = await check();
    if (value) return value;
    await delay(45);
  } while (Date.now() < expires);
  assert.fail("Index watch change did not arrive");
}

const locationsOf = (line, identifier) => line.indexOf(identifier) + 1;

test("incremental Git index resolves native TS/JS symbols and reuses durable inventory after reopen", { timeout: 30_000 }, async (t) => {
  const f = await fixture(t);
  const declaration = "export function WorkspaceLabel(name: string) { return name; }";
  const usage = "const presented = WorkspaceLabel('main');";
  const consumer = 'export const delegated = WorkspaceLabel("from-js");';
  await Promise.all([
    write(f.project, ".gitignore", "ignored/\n"),
    write(f.project, "tsconfig.json", JSON.stringify({ compilerOptions: { module: "ESNext", moduleResolution: "Bundler", baseUrl: ".", paths: { "@work/*": ["src/*"] } } })),
    write(f.project, "src/defs.ts", declaration + "\n"),
    write(f.project, "src/consumer.ts", 'import { WorkspaceLabel } from "@work/defs";\n' + usage + "\n"),
    write(f.project, "src/legacy.js", 'import { WorkspaceLabel } from "./defs";\n' + consumer + "\n"),
    write(f.project, "src/unrelated.ts", "export const WorkspaceLabel = 0;\n"),
    write(f.project, "src/crossing.ts", 'import { outside } from "../../outside/private";\nconst leak = outside();\n'),
    write(f.project, "ignored/never.ts", "export const hiddenIgnored = true;"),
    write(f.project, ".git/hidden-note", "archive"),
    write(f.project, ".codex/sessions/legacy.jsonl", "persisted private chat"),
    write(f.outside, "private.ts", "export function outside() { return 7; }"),
  ]);
  await git(f.project, "add", "--", "src", ".gitignore", "tsconfig.json");
  await git(f.project, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "index");
  await git(f.project, "branch", "feature/index-ready");
  await fs.symlink(f.outside, path.join(f.project, "reparse"), process.platform === "win32" ? "junction" : "dir");
  const index = f.index();
  const first = await index.status(f.project);
  assert.equal(first.watching, true);
  assert.ok(first.stats.parsed >= 5);
  const files = await index.search(f.project, { query: "sq", kinds: ["file"] });
  const names = await index.search(f.project, { query: "", kinds: ["file", "directory"], limit: 80 });
  assert.ok(!names.hits.some((hit) => /ignored|\.git\/|\.codex|reparse/.test(hit.path)));
  assert.ok(names.hits.some((hit) => hit.kind === "directory" && hit.path === "src"));
  assert.equal(files.hits.some((hit) => hit.path.includes(".codex")), false);
  const branch = await index.search(f.project, { query: "featind", kinds: ["branch"] });
  assert.equal(branch.hits[0].ref, "refs/heads/feature/index-ready");
  assert.equal(branch.hits[0].commit, await git(f.project, "rev-parse", "HEAD"));

  const pos = { path: "src/consumer.ts", line: 2, column: locationsOf(usage, "WorkspaceLabel") };
  const defs = await index.definitions(f.project, pos);
  assert.deepEqual(defs.locations, [{ path: "src/defs.ts", line: 1, column: locationsOf(declaration, "WorkspaceLabel"), length: "WorkspaceLabel".length, kind: "definition" }]);
  const refs = (await index.references(f.project, pos)).locations;
  assert.ok(refs.some((loc) => loc.path === "src/consumer.ts" && loc.line === 2 && loc.kind === "reference"));
  assert.ok(refs.some((loc) => loc.path === "src/legacy.js" && loc.line === 2 && loc.column === locationsOf(consumer, "WorkspaceLabel")));
  assert.ok(!refs.some((loc) => loc.path === "src/unrelated.ts"));
  const crossing = (await index.definitions(f.project, { path: "src/crossing.ts", line: 2, column: 14 })).locations;
  assert.deepEqual(crossing, [{ path: "src/crossing.ts", line: 1, column: 10, length: 7, kind: "definition" }]);

  const symbol = await index.search(f.project, { query: "workspacelabel", kinds: ["symbol"] });
  assert.ok(symbol.hits.some((hit) => hit.path === "src/defs.ts" && hit.line === 1 && hit.column === locationsOf(declaration, "WorkspaceLabel")));
  await fs.rename(path.join(f.project, "src", "unrelated.ts"), path.join(f.project, "src", "renamed.ts"));
  await write(f.project, "src/new.ts", "export const NewDeclaration = 42;\n");
  await fs.unlink(path.join(f.project, "src", "crossing.ts"));
  await write(f.project, "src/defs.ts", "// move the definition down\n" + declaration + "\n");
  await eventually(async () => {
    const result = await index.search(f.project, { query: "", kinds: ["file", "symbol"], limit: 80 });
    return result.hits.some((hit) => hit.path === "src/renamed.ts") &&
      result.hits.some((hit) => hit.kind === "symbol" && hit.label === "NewDeclaration") &&
      !result.hits.some((hit) => ["src/unrelated.ts", "src/crossing.ts"].includes(hit.path));
  });
  assert.ok((await index.status(f.project)).stats.parsed < first.stats.parsed);
  await index.close();

  const reopened = f.index();
  const second = await reopened.status(f.project);
  assert.equal(second.stats.parsed, 0);
  assert.equal(second.stats.reused, second.stats.found);
  assert.ok((await reopened.search(f.project, { query: "newdec", kinds: ["symbol"] })).hits.some((hit) => hit.path === "src/new.ts"));
  assert.deepEqual((await reopened.definitions(f.project, pos)).locations, defs.locations.map((item) => ({ ...item, line: 2 })));
});

test("native ripgrep reports scoped matches with UTF-16 columns", async (t) => {
  const listing = spawnSync(process.platform === "win32" ? "where.exe" : "which", ["rg"], { encoding: "utf8", windowsHide: true });
  const rg = listing.stdout?.split(/\r?\n/).find((file) => path.isAbsolute(file));
  if (!rg) return t.skip("No existing native ripgrep executable");
  const f = await fixture(t);
  await Promise.all([
    write(f.project, ".gitignore", "ignored/\n"),
    write(f.project, "src/one.txt", "中文🚀 needle sample\n"),
    write(f.project, "ignored/off.txt", "needle blocked\n"),
    write(f.project, ".env.local", "needle secret\n"),
    write(f.project, ".codex/sessions/data.jsonl", "needle history\n"),
    write(f.outside, "external.txt", "needle outside\n"),
  ]);
  await fs.symlink(f.outside, path.join(f.project, "reparse"), process.platform === "win32" ? "junction" : "dir");
  const index = f.index({ resolveRipgrep: () => rg });
  assert.equal((await index.status(f.project)).ripgrep, true);
  assert.deepEqual(await index.text(f.project, { query: "needle" }), { truncated: false, matches: [{
    path: "src/one.txt", line: 1, column: 6, length: 6, preview: "中文🚀 needle sample",
  }] });
  await assert.rejects(index.text(f.project, { query: "needle", path: "reparse" }), /index_path_invalid/);
  await assert.rejects(index.text(f.project, { query: "needle", path: "ignored/off.txt" }), /index_path_invalid/);
  await assert.rejects(index.text(f.project, { query: "needle", path: "../outside" }), /index_path_invalid/);
});

test("only matching-root session metadata can enter a sender's suggestion index", async (t) => {
  const f = await fixture(t, false);
  const handlers = new Map();
  const sessionRecords = [
    { cwd: f.project, id: "scope-allowed", title: "Allowed reference", path: "opaque local path", updatedAt: 42 },
    { cwd: f.outside, id: "scope-fenced", title: "Private reference", updatedAt: 56 },
  ];
  const dispose = registerWorkspaceIndexIpc({
    ipcMain: { handle: (key, fn) => handlers.set(key, fn), removeHandler: (key) => handlers.delete(key) },
    recordForEvent: ({ sender }) => sender === 1 ? { config: { surface: "codex", routeTier: "full", cwd: f.project } } : undefined,
    createIndex: () => f.index(), sessionReferences: () => sessionRecords,
  });
  try {
    await assert.rejects(handlers.get("indexing:search")({ sender: 2 }, {}), /index_scope_unavailable/);
    const { hits } = await handlers.get("indexing:search")({ sender: 1 }, { query: "ref", kinds: ["session"], cwd: f.outside });
    assert.deepEqual(hits, [{ kind: "session", sessionId: "scope-allowed", label: "Allowed reference", updatedAt: 42 }]);
  } finally {
    await dispose();
  }
});

test("selected references resolve against live indexed identities and carry only project metadata", async (t) => {
  const f = await fixture(t);
  await write(f.project, "src/source.ts", "export function alpha() {}\n");
  await git(f.project, "add", "--", "src");
  await git(f.project, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "index");
  await git(f.project, "branch", "test-alpha");
  const index = f.index();
  const sessions = [
    { cwd: f.project, id: "allowed", title: "Alpha notebook", privateBody: "never send source chat", path: "private file" },
    { cwd: f.outside, id: "foreign", title: "Alpha foreign" },
  ];
  const { hits } = await index.search(f.project, { query: "alpha", kinds: ["symbol", "branch", "session"] }, sessions);
  const { hits: files } = await index.search(f.project, { query: "source", kinds: ["file"] });
  const selected = [...hits, ...files];
  assert.equal(selected.length, 4);
  const verified = await index.resolveReferences(f.project, { targets: selected }, sessions);
  assert.deepEqual(verified, selected);
  const payload = withWorkspaceReferences("Inspect selected project sources", verified);
  assert(!/never send source chat|private file|Alpha notebook|Alpha foreign/.test(payload));
  assert.deepEqual(JSON.parse(payload.split("\n").at(-1)).find(({ kind }) => kind === "session"),
    { kind: "session", sessionId: "allowed" });
  await assert.rejects(index.resolveReferences(f.project, { targets: [{ kind: "session", sessionId: "foreign" }] }, sessions), /index_reference_changed/);
  await assert.rejects(index.resolveReferences(f.project, { targets: [{ kind: "file", path: "../outside/private.ts" }] }), /index_reference_changed/);
  const symbol = hits.find(({ kind }) => kind === "symbol");
  await assert.rejects(index.resolveReferences(f.project, { targets: [{ ...symbol, line: 17 }] }), /index_reference_changed/);
  await git(f.project, "branch", "-D", "test-alpha");
  await assert.rejects(index.resolveReferences(f.project, { targets: [hits.find(({ kind }) => kind === "branch")] }), /index_reference_changed/);
  await fs.unlink(path.join(f.project, "src", "source.ts"));
  await assert.rejects(index.resolveReferences(f.project, { targets: files }), /index_reference_changed/);
  const refreshed = await index.refresh(f.project);
  assert.equal(refreshed.root, f.project);
  assert.equal(refreshed.stats.found, 0);
});

test("an in-flight index result cannot cross a Pi session switch in the same project", async (t) => {
  const f = await fixture(t, false);
  const handlers = new Map();
  const ready = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const record = { config: { surface: "codex", routeTier: "full", cwd: f.project }, sessionId: "first" };
  const dispose = registerWorkspaceIndexIpc({
    ipcMain: { handle: (key, fn) => handlers.set(key, fn), removeHandler: (key) => handlers.delete(key) },
    recordForEvent: () => record,
    currentSession: (current) => current.sessionId,
    createIndex: () => f.index(),
    sessionReferences: async () => { ready.resolve(); await resume.promise; return []; },
  });
  try {
    const searching = handlers.get("indexing:search")({}, { kinds: ["session"] });
    await ready.promise;
    record.sessionId = "second";
    resume.resolve();
    await assert.rejects(searching, /index_scope_unavailable/);
  } finally {
    await dispose();
  }
});

test("measures warm fuzzy lookup over 2,048 real workspace files", { timeout: 35_000 }, async (t) => {
  const f = await fixture(t, false);
  const categories = 32;
  for (let directory = 0; directory < categories; directory++) {
    const name = path.join(f.project, "module-" + String(directory).padStart(2, "0"));
    await fs.mkdir(name);
    await Promise.all(Array.from({ length: 64 }, (_, index) => fs.writeFile(path.join(name,
      "catalog-item-" + String(index).padStart(3, "0") + ".txt"), "fixture text\n")));
  }
  const index = f.index();
  const status = await index.status(f.project);
  assert.equal(status.stats.found, 2048 + categories);
  const query = { query: "ctlgit031", kinds: ["file"], limit: 8 };
  await index.search(f.project, query);
  // A warm query is pure in-memory work, so its budget is CPU time. Wall-clock time also counts every moment the
  // test process waits for a core on a loaded machine, which says nothing about the index.
  // (The Windows CPU clock ticks every 15.6 ms, so single samples are coarse; the mean over all searches is exact.)
  const samples = [];
  const total = process.cpuUsage();
  for (let attempt = 0; attempt < 60; attempt++) {
    const before = process.cpuUsage();
    const result = await index.search(f.project, query);
    const used = process.cpuUsage(before);
    samples.push((used.user + used.system) / 1000);
    assert.equal(result.hits.length, 8);
    assert.ok(result.hits.every((hit) => hit.path.endsWith("catalog-item-031.txt")));
  }
  const all = process.cpuUsage(total);
  const mean = (all.user + all.system) / 1000 / samples.length;
  samples.sort((left, right) => left - right);
  const p95 = samples[Math.ceil(samples.length * .95) - 1];
  t.diagnostic("Windows fixture warm fuzzy CPU P95 " + p95.toFixed(2) + " ms, mean " + mean.toFixed(2) + " ms, across " + samples.length + " searches and 2,048 files");
  assert.ok(p95 < 150, "Warm query P95 should remain within the measured interactive budget");
  assert.ok(mean < 25, "Warm query mean CPU should remain within the measured interactive budget");
});

test("the pinned ripgrep that ships with the app turns text search on, so the panel never asks people to install it", async (t) => {
  const { resolveSearchTool } = await import("../electron/workspace/search-tools.cjs");
  const bundled = await resolveSearchTool("rg");
  if (!bundled) return t.skip("search tools are not prepared in this checkout");
  const f = await fixture(t);
  const index = f.index({ resolveRipgrep: async () => bundled.path });
  assert.equal((await index.status(f.project)).ripgrep, true);
  const main = await fs.readFile(new URL("../electron/main.cjs", import.meta.url), "utf8");
  assert.match(main, /resolveRipgrep: resolveBundledOrInstalledRipgrep/);
  const panel = await fs.readFile(new URL("../src/WorkbenchIndexPanel.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(panel, /[Ii]nstall ripgrep|安装 ripgrep/);
});

test("text search keeps its matches when ripgrep cannot read one file (exit 2)", async (t) => {
  if (process.platform !== "win32") return t.skip("a locked file is a Windows case");
  const { resolveSearchTool } = await import("../electron/workspace/search-tools.cjs");
  const bundled = await resolveSearchTool("rg");
  if (!bundled) return t.skip("search tools are not prepared in this checkout");
  const f = await fixture(t);
  await write(f.project, "a.txt", "needle in a readable file\n");
  await write(f.project, "locked.txt", "needle in a file another program holds\n");
  const lockedPath = path.join(f.project, "locked.txt");
  const holder = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    `$h=[IO.File]::Open($env:LOCKED,'Open','ReadWrite','None'); [Console]::Out.WriteLine('locked'); Start-Sleep -Seconds 60; $h.Close()`],
    { env: { ...process.env, LOCKED: lockedPath }, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
  const released = new Promise((resolve) => holder.once("exit", resolve));
  try {
    await new Promise((resolve, reject) => { holder.stdout.once("data", resolve); holder.once("error", reject); holder.once("exit", () => reject(new Error("lock holder exited"))); });
    const index = f.index({ resolveRipgrep: async () => bundled.path });
    const found = await index.text(f.project, { query: "needle" });
    assert.deepEqual(found.matches.map((m) => m.path), ["a.txt"]);
  } finally {
    holder.kill();
    await released;
  }
});
