import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import rules from "../electron/workbench-rules/rules-service.cjs";

const { createRulesService, MAX_CONTEXT_BYTES } = rules;
const exec = promisify(execFile);
const digest = (value) => createHash("sha256").update(value).digest("hex");

async function write(root, relative, text) {
  const destination = path.join(root, relative);
  await fs.mkdir(path.dirname(destination), { recursive: true });
  await fs.writeFile(destination, text);
  return destination;
}

async function fixture(t, files = {}) {
  const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "beichen-workbench-rules-")));
  t.after(() => fs.rm(temp, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 }));
  const root = path.join(temp, "project");
  const stateDir = path.join(temp, "app", "rules");
  await fs.mkdir(root);
  const git = (...args) => exec("git", ["-C", root, ...args], { windowsHide: true });
  await git("init", "--initial-branch=main");
  await write(root, "README.md", "Disposable rules fixture\n");
  for (const [file, body] of Object.entries(files)) await write(root, file, body);
  await git("-c", "core.autocrlf=false", "add", "--all");
  await git("-c", "user.email=fixture@example.invalid", "-c", "user.name=Workbench fixture", "commit", "--quiet", "-m", "fixture");
  return { temp, root, stateDir, git, service: createRulesService({ stateDir }) };
}

const byFile = (value, file) => value.sources.find((source) => source.file === file);

test("real nested and linked Git worktrees resolve canonical rule layers and path provenance", async (t) => {
  const f = await fixture(t, {
    "GEMINI.md": "## Testing\nUse the broad command.\n",
    "CLAUDE.md": "## Testing\nUse the shared command.\n",
    ".claude/CLAUDE.md": "Use the project memory.\n",
    ".claude/rules/layout.md": "Load ordinary directory memory.\n",
    ".claude/rules/languages/typescript.md": "---\npaths:\n  - 'clients/**/src/*.{ts,tsx}'\n---\nUse typed fixtures.\n",
    ".claude/rules/release.md": "---\npaths: 'releases/**/*.yaml'\n---\nRelease only from marked jobs.\n",
    "AGENTS.md": "Base agent instructions.\n",
    "AGENTS.override.md": "Root agent override.\n",
    "GUARDRAILS.md": "Root guardrails.\n",
    "clients/AGENTS.md": "Clients-specific instructions.\n",
    "clients/AGENTS.override.md": "\n ",
    "clients/web/CLAUDE.local.md": "## Testing\nRun the web command.\n",
    "clients/web/src/entry.ts": "export {};\n",
    "releases/AGENTS.md": "Release target instructions.\n",
    "releases/nightly/only.yaml": "name: nightly\n",
  });
  await write(f.temp, "AGENTS.md", "Outside repository instruction canary.\n");
  const linked = path.join(f.temp, "linked");
  await f.git("worktree", "add", "--detach", linked, "HEAD");
  await write(linked, "clients/web/AGENTS.md", "Exact linked worktree instructions.\n");
  const rootCwd = path.join(linked, "clients", "web");
  const received = await f.service.discover({ cwd: rootCwd, targetPaths: ["clients/web/src/entry.ts"] });
  assert.equal(received.root, linked);
  assert.equal(received.cwd, rootCwd);
  assert.equal(received.bytes, Buffer.byteLength(received.context));
  assert.equal(received.digest, digest(received.context));
  assert.deepEqual(received.priority, ["gemini", "claude", "agents", "guardrails"]);
  assert.equal(byFile(received, "AGENTS.md").state, "shadowed");
  assert.equal(byFile(received, "clients/AGENTS.override.md").state, "empty");
  assert.equal(byFile(received, "clients/AGENTS.md").state, "active");
  assert.equal(byFile(received, "clients/web/AGENTS.md").state, "active");
  assert.equal(byFile(received, ".claude/rules/release.md").state, "out-of-scope");
  assert.ok(!byFile(received, "releases/AGENTS.md"));
  const typed = byFile(received, ".claude/rules/languages/typescript.md");
  assert.equal(typed.state, "active");
  assert.deepEqual(typed.scope.rulePaths, ["clients/**/src/*.{ts,tsx}"]);
  assert.deepEqual(typed.scope.targets, ["clients/web/src/entry.ts"]);
  assert.match(received.context, /Applies to "clients\/web\/src\/entry.ts"/);
  assert.match(received.context, /Exact linked worktree instructions/);
  assert.doesNotMatch(received.context, /Outside repository instruction canary|Base agent instructions|Release only from/);
  assert.ok(received.context.indexOf("Use the broad command") < received.context.indexOf("Root guardrails"));
  assert.ok(received.context.indexOf("Root guardrails") < received.context.indexOf("Run the web command"));
  const overlap = received.conflicts.find((entry) => entry.kind === "different-section" && entry.heading === "testing");
  assert.equal(overlap.higherPriority, byFile(received, "clients/web/CLAUDE.local.md").id);
  assert.deepEqual(received.conflicts.find(({ kind }) => kind === "override").sourceIds,
    [byFile(received, "AGENTS.md").id, byFile(received, "AGENTS.override.md").id]);

  const sibling = await f.service.discover({ cwd: rootCwd, targetPaths: ["releases/nightly/only.yaml"] });
  assert.equal(byFile(sibling, "releases/AGENTS.md").scope.selected, false);
  assert.deepEqual(byFile(sibling, "releases/AGENTS.md").scope.targets, ["releases/nightly/only.yaml"]);
  assert.match(sibling.context, /Release only from marked jobs/);
  assert.doesNotMatch(sibling.context, /Use typed fixtures/);
  assert.deepEqual(await f.service.discover({ cwd: rootCwd, targetPaths: ["releases/nightly/only.yaml"] }), sibling);
});

test("includes stay bounded by the Git checkout and reject real junctions and hard links", async (t) => {
  const f = await fixture(t, {
    "GEMINI.md": "# Gemini\n@docs/workflow.md\n@../outside/canary.md\n@.codex/AGENTS.md\n@escape/canary.md\n```md\n@docs/fenced.md\n```\n",
    "CLAUDE.md": "# Claude\n@docs/workflow.md\n",
    "AGENTS.md": "Readable fallback.\n",
    "docs/workflow.md": "Known workflow from the selected project.\n@../GEMINI.md\n",
    "docs/fenced.md": "Unexpanded fenced sentence.\n",
  });
  const outside = await fs.mkdir(path.join(f.temp, "outside"), { recursive: true });
  assert.ok(outside);
  const probe = await write(outside, "canary.md", "Outside linked canary.\n");
  await write(outside, "CLAUDE.md", "Outside vendor junction source.\n");
  await fs.symlink(outside, path.join(f.root, "escape"), process.platform === "win32" ? "junction" : "dir");
  await fs.symlink(outside, path.join(f.root, ".claude"), process.platform === "win32" ? "junction" : "dir");
  await fs.link(probe, path.join(f.root, "AGENTS.override.md"));
  await write(f.root, ".codex/AGENTS.md", "Private profile fixture.\n");

  const resolved = await f.service.discover({ cwd: f.root });
  const gemini = byFile(resolved, "GEMINI.md");
  assert.equal(gemini.state, "active");
  assert.ok(gemini.includes.some((entry) => entry.file === "docs/workflow.md" && entry.state === "included"));
  assert.ok(gemini.includes.some((entry) => entry.file === "GEMINI.md" && entry.state === "include-cycle"));
  assert.ok(gemini.includes.some((entry) => entry.file === "escape/canary.md" && entry.state === "unsafe-path"));
  assert.ok(gemini.includes.some((entry) => entry.state === "unsafe-include"));
  assert.equal(byFile(resolved, "AGENTS.override.md").state, "refused");
  assert.equal(byFile(resolved, "AGENTS.md").state, "active");
  assert.match(resolved.context, /Known workflow from the selected project/);
  assert.match(resolved.context, /@docs\/fenced.md/);
  assert.doesNotMatch(resolved.context, /Outside linked canary|Outside vendor junction|Private profile fixture|Unexpanded fenced sentence/);
  for (const targetPaths of [["../outside/canary.md"], ["escape/canary.md"], [".codex/AGENTS.md"], ["docs/workflow.md:stream"]]) {
    await assert.rejects(f.service.discover({ cwd: f.root, targetPaths }));
  }
});

test("global rules round trip only from confirmed app-owned copies with deterministic revision and enable state", async (t) => {
  const f = await fixture(t, { "AGENTS.md": "Authoritative project rule.\n" });
  const privateGlobal = await write(f.temp, ".codex/AGENTS.md", "Out-of-scope profile instruction canary.\n");
  const before = await fs.readFile(privateGlobal);
  assert.deepEqual(f.service.listGlobalRules(), []);
  await assert.rejects(fs.stat(f.stateDir), { code: "ENOENT" });
  const input = { standard: "claude", label: "Approved workspace rules", content: "Use tests 台。\r\n" };
  const initial = f.service.importGlobalRule(input);
  assert.equal(initial.content, input.content);
  assert.equal(initial.sha256, digest(input.content));
  const reopened = createRulesService({ stateDir: f.stateDir });
  assert.deepEqual(reopened.listGlobalRules(), [initial]);
  assert.throws(() => reopened.importGlobalRule({ ...input, content: "Unauthorized revision" }), /review/i);
  reopened.setGlobalRuleEnabled({ id: initial.id, enabled: false });
  assert.equal(reopened.importGlobalRule(input).enabled, false);
  let observed = await reopened.discover({ cwd: f.root });
  assert.equal(observed.sources[0].state, "disabled");
  assert.doesNotMatch(observed.context, /Use tests/);
  const revised = reopened.importGlobalRule({ ...input, content: "Persist revised rule.\n", expectedSha: initial.sha256 });
  assert.equal(revised.id, initial.id);
  observed = await reopened.discover({ cwd: f.root });
  assert.equal(observed.sources[0].origin, "global");
  assert.ok(observed.context.indexOf("Persist revised rule") < observed.context.indexOf("Authoritative project rule"));
  assert.doesNotMatch(JSON.stringify(observed), /Out-of-scope profile instruction canary/);
  assert.deepEqual(await fs.readFile(privateGlobal), before);
  const invalidOwner = createRulesService({ stateDir: path.join(f.temp, ".codex", "new") });
  assert.throws(() => invalidOwner.importGlobalRule(input), /app-owned/i);
  await assert.rejects(fs.stat(path.join(f.temp, ".codex", "new")), { code: "ENOENT" });
});

test("oversize, invalid and omitted sources keep visible exact scope with a bounded prompt", async (t) => {
  const f = await fixture(t, {
    "GUARDRAILS.md": "Highest priority active.\n",
    "AGENTS.md": "源".repeat(800),
    "CLAUDE.md": "保".repeat(9_000),
    ".claude/rules/broken.md": "---\npaths: 42\n---\nMalformed broad permission fixture.\n",
    ".claude/rules/empty-frontmatter.md": "---\n---\nPlain metadata accepted.\n",
    "GEMINI.md": "# File docs\n@loop.md\n",
    "loop.md": "Sensitive local canary\n",
  });
  await fs.writeFile(path.join(f.root, "loop.md"), Buffer.from([0xe9, 0xff, 0x00]));
  const result = await f.service.discover({ cwd: f.root, maxContextBytes: 1_024 });
  assert.ok(result.bytes <= 1_024 && result.bytes === Buffer.byteLength(result.context));
  assert.equal(byFile(result, "CLAUDE.md").reason, "file-limit");
  assert.equal(byFile(result, "AGENTS.md").state, "omitted");
  assert.equal(byFile(result, ".claude/rules/broken.md").reason, "invalid-frontmatter");
  assert.ok(result.issues.some((issue) => issue.file === "loop.md" && issue.reason === "encoding"));
  assert.match(result.context, /Highest priority active/);
  assert.match(result.context, /Plain metadata accepted/);
  assert.match(result.context, /Some rule sources could not be loaded/);
  assert.doesNotMatch(result.context, /Malformed broad permission|Sensitive local canary|源/);
  await assert.rejects(f.service.discover({ cwd: f.root, maxContextBytes: MAX_CONTEXT_BYTES + 1 }), /byte limit/);
});
