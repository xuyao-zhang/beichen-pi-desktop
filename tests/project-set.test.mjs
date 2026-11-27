import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { createWorktreeService } from "../electron/workspace/worktree-service.cjs";
import { createProjectSetService } from "../electron/project-set/service.cjs";
import { createProjectFolderPicker, registerProjectSetIpc } from "../electron/project-set/ipc.cjs";

const exec = promisify(execFile);
const windows = process.platform === "win32";
const git = (cwd, ...args) => exec("git", ["-C", cwd, ...args], { windowsHide: true,
  env: { ...process.env, GIT_CONFIG_GLOBAL: windows ? "NUL" : "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0",
    GIT_OPTIONAL_LOCKS: "0" } });

async function makeRepo(directory, files) {
  await fs.mkdir(directory, { recursive: true });
  await git(directory, "init", "-b", "main");
  await git(directory, "config", "core.autocrlf", "false");
  for (const [name, bytes] of Object.entries(files)) {
    const target = path.join(directory, name);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, bytes);
  }
  await git(directory, "add", "--all");
  await git(directory, "-c", "user.name=Project scope QA", "-c", "user.email=project@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "fixture");
}

async function fixture(t, withWorktree = false) {
  const owned = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "beichen-project-set-"));
  t.after(() => fs.rm(owned, { recursive: true, force: true, maxRetries: 4, retryDelay: 40 }));
  const original = path.join(owned, "primary project");
  const external = path.join(owned, "external project");
  const isolated = path.join(owned, "other project");
  const runtimeRoot = path.join(owned, "protected application");
  const secondary = path.join(external, "subfolder");
  const metadata = path.join(owned, "app-managed data");
  await Promise.all([makeRepo(original, { "main.txt": "Root source\n", "nested/inside.txt": "Primary checkout scope\n" }),
    makeRepo(external, { "subfolder/ref.txt": "first line\r\nsecond line α\r\nthird line\r\n", "unselected.txt": "Outside the selected subfolder\n" }),
    makeRepo(isolated, { "another.txt": "Other native project\n" }), fs.mkdir(runtimeRoot)]);
  const actor = { scope: { cwd: original, sessionId: randomUUID(), generation: 0 } };
  const outsider = { scope: { cwd: isolated, sessionId: randomUUID(), generation: 0 } };
  const observeEnvironment = [];
  const worktrees = createWorktreeService({ stateDir: metadata });
  const managed = withWorktree ? await worktrees.create({ cwd: original, title: "Project set fixture" }) : undefined;
  function open() {
    return createProjectSetService({ stateDir: path.join(runtimeRoot, "project-set"), resolveScope: (record) => record.scope,
      readWorktree: (input) => worktrees.status(input), protectedRoots: [runtimeRoot, metadata],
      readEnvironment(_record, target) {
        observeEnvironment.push(target);
        return { ...target, id: "local-active", kind: "local", label: "Trusted Local", verified: true, unrelatedSecret: "fixture must remain private" };
      },
    });
  }
  return { owned, original, external, isolated, secondary, runtimeRoot, actor, outsider, observeEnvironment, managed, open };
}

async function add(api, actor, path) { return api.addPickedFolder(actor, path, await api.anchor(actor)); }

test("real Git project and managed Worktree share durable attached folders while execution identity stays primary", { timeout: 25_000 }, async (t) => {
  const f = await fixture(t, true);
  const api = f.open();
  const initial = await api.view(f.actor);
  assert.equal(initial.folders.length, 1);
  assert.equal(initial.folders[0].kind, "git");
  const selectedBefore = structuredClone(f.actor.scope);
  const external = await add(api, f.actor, f.secondary);
  assert.equal(external.kind, "git");
  assert.equal(external.access, "reference");
  assert.equal((await add(api, f.actor, f.secondary)).id, external.id);
  await api.selectReferenceRoot(f.actor, external.id);
  assert.deepEqual(f.actor.scope, selectedBefore);
  const firstReference = await api.readReference(f.actor, { rootId: external.id, path: "ref.txt", startLine: 2, lineCount: 1 });
  assert.equal(firstReference.quote, "2 second line α");

  const reopened = f.open();
  f.actor.scope = { cwd: path.join(f.managed.cwd, "nested"), sessionId: randomUUID(), generation: 1, workspaceId: f.managed.workspaceId };
  const active = await reopened.view(f.actor);
  assert.equal(active.projectId, initial.projectId);
  assert.equal(active.referenceRootId, external.id);
  assert.equal(active.active.cwd, f.actor.scope.cwd);
  assert.equal(active.active.sessionId, f.actor.scope.sessionId);
  assert.equal(active.active.worktree.id, f.managed.workspaceId);
  assert.equal(active.active.worktree.root, f.managed.cwd);
  assert.deepEqual(active.active.environment, { id: "local-active", kind: "local", label: "Trusted Local", verified: true });
  assert.deepEqual(f.observeEnvironment.at(-1), { cwd: f.actor.scope.cwd, sessionId: f.actor.scope.sessionId, worktreeId: f.managed.workspaceId });
  assert.ok(!JSON.stringify(active).includes("fixture must remain private"));
  await assert.rejects(reopened.preparePrompt(f.actor, "Current question", [firstReference]), /project_set_reference_stale/);
  const original = f.actor.scope;
  f.actor.scope = { ...original, cwd: f.external };
  await assert.rejects(reopened.view(f.actor), /project_set_worktree_unavailable/);
  f.actor.scope = original;
  assert.equal((await reopened.readReference(f.actor, { rootId: active.folders[0].id, path: "inside.txt" })).quote, "1 Primary checkout scope");
  await assert.rejects(reopened.remove(f.actor, active.folders[0].id), /project_set_primary_folder_required/);

  for (const folder of [f.original, f.external, f.managed.cwd]) assert.equal((await git(folder, "status", "--porcelain=v1", "-z")).stdout, "");
});

test("only reviewed relative content from authorized folders reaches the composer and receipts are exact", async (t) => {
  const f = await fixture(t);
  const api = f.open();
  const item = await add(api, f.actor, f.secondary);
  const forgedOwner = { scope: { ...f.actor.scope } };
  const input = { rootId: item.id, path: "ref.txt", startLine: 2, lineCount: 1 };
  const evidence = await api.readReference(f.actor, input);
  await assert.rejects(api.preparePrompt(forgedOwner, "Other window", [evidence]), /project_set_reference_stale/);
  await assert.rejects(api.preparePrompt(f.actor, "Tampered", [{ ...evidence, quote: "different content" }]), /project_set_reference_stale/);
  await assert.rejects(api.readReference(f.outsider, input), /project_set_folder_not_authorized/);
  await assert.rejects(api.readReference(f.actor, { ...input, path: "../unselected.txt" }), /project_set_reference_path_invalid/);
  await assert.rejects(api.readReference(f.actor, { ...input, path: path.join(f.external, "unselected.txt") }), /project_set_reference_path_invalid/);
  const prompt = await api.preparePrompt(f.actor, "Question", [evidence]);
  assert.match(prompt, /second line α/);
  assert.doesNotMatch(prompt, /first line|third line|unselected/);
  assert.equal(prompt.includes(f.owned), false);
  assert.equal(prompt.includes(evidence.receipt), false);

  await fs.writeFile(path.join(f.secondary, "ref.txt"), "first line\nnew content\n");
  await assert.rejects(api.preparePrompt(f.actor, "Stale quote", [evidence]), /project_set_reference_stale/);
  const current = await api.readReference(f.actor, input);
  assert.equal(await api.remove(f.actor, item.id), true);
  await assert.rejects(api.preparePrompt(f.actor, "Removed root", [current]), /project_set_folder_not_authorized/);
  const reauthorized = await add(api, f.actor, f.secondary);
  assert.notEqual(item.id, reauthorized.id);
  await assert.rejects(api.preparePrompt(f.actor, "Still revoked", [current]), /project_set_folder_not_authorized/);
  assert.equal(await fs.readFile(path.join(f.secondary, "ref.txt"), "utf8"), "first line\nnew content\n");
});

test("secondary links, protected descendants and physically replaced folders stay outside authorization", async (t) => {
  const f = await fixture(t);
  const api = f.open();
  const original = await add(api, f.actor, f.secondary);
  const link = path.join(f.owned, "linked root");
  await fs.symlink(f.secondary, link, windows ? "junction" : "dir");
  await assert.rejects(add(api, f.actor, link), /project_set_folder_unavailable/);
  const fileLink = path.join(f.secondary, "foreign.txt");
  await fs.link(path.join(f.isolated, "another.txt"), fileLink);
  await assert.rejects(api.readReference(f.actor, { rootId: original.id, path: "foreign.txt" }), /project_set_reference_unavailable/);

  const broad = await add(api, f.actor, f.owned);
  await fs.writeFile(path.join(f.runtimeRoot, "user-history-canary.txt"), "disposable protected evidence");
  await assert.rejects(api.readReference(f.actor, { rootId: broad.id, path: "protected application/user-history-canary.txt" }), /project_set_reference_path_protected/);
  const separate = path.join(f.owned, ".codex", "sessions");
  await fs.mkdir(separate, { recursive: true });
  await fs.writeFile(path.join(separate, "test.jsonl"), "disposable history fixture");
  await assert.rejects(add(api, f.actor, separate), /project_set_folder_protected/);
  await assert.rejects(api.readReference(f.actor, { rootId: broad.id, path: ".codex/sessions/test.jsonl" }), /project_set_reference_path_invalid/);

  await fs.rename(f.secondary, path.join(f.external, "prior folder"));
  await fs.mkdir(f.secondary);
  await fs.writeFile(path.join(f.secondary, "ref.txt"), "A different directory");
  const observed = (await api.view(f.actor)).folders.find((member) => member.id === original.id);
  assert.equal(observed.available, false);
  await assert.rejects(api.selectReferenceRoot(f.actor, original.id), /project_set_folder_changed/);
  await assert.rejects(api.readReference(f.actor, { rootId: original.id, path: "ref.txt" }), /project_set_folder_changed/);
  const newGrant = await add(api, f.actor, f.secondary);
  assert.notEqual(newGrant.id, original.id);
  assert.equal((await api.readReference(f.actor, { rootId: newGrant.id, path: "ref.txt" })).quote, "1 A different directory");
});

test("a stale native folder picker and replacement of a real Git identity do not inherit membership", async (t) => {
  const f = await fixture(t);
  const api = f.open();
  const before = await api.anchor(f.actor);
  f.actor.scope = { ...f.actor.scope, sessionId: randomUUID(), generation: 1 };
  await assert.rejects(api.addPickedFolder(f.actor, f.secondary, before), /project_set_scope_changed/);
  await add(api, f.actor, f.secondary);
  const prior = await api.view(f.actor);
  await fs.rename(path.join(f.original, ".git"), path.join(f.original, ".old-git-fixture"));
  await git(f.original, "init", "-b", "new-test-branch");
  const replacement = await api.view(f.actor);
  assert.notEqual(prior.projectId, replacement.projectId);
  assert.equal(replacement.folders.length, 1);
  assert.equal((await fs.readFile(path.join(f.original, "main.txt"), "utf8")), "Root source\n");
});

test("the open-directory chooser is explicit and stale or shutdown dialogs cannot publish folder grants", async (t) => {
  const f = await fixture(t);
  const api = f.open();
  const handlers = new Map();
  const requested = Promise.withResolvers();
  const dialogResult = Promise.withResolvers();
  const actorWindow = { ...f.actor, window: {} };
  const picker = createProjectFolderPicker({ showOpenDialog(window, options) {
    assert.equal(window, actorWindow.window);
    assert.deepEqual(options.properties, ["openDirectory", "noResolveAliases", "dontAddToRecent"]);
    requested.resolve();
    return dialogResult.promise;
  } });
  const dispose = registerProjectSetIpc({ ipcMain: { handle: (key, callback) => handlers.set(key, callback),
    removeHandler: (key) => handlers.delete(key) }, recordForEvent: ({ id }) => id === 1 ? actorWindow : undefined,
    canAccess: (record) => record === actorWindow, getService: () => api, chooseFolder: picker });
  t.after(dispose);
  const add = handlers.get("project-set:add");
  await assert.rejects(add({ id: 0 }, { locale: "en" }), /project_set_scope_unavailable/);
  await assert.rejects(add({ id: 1 }, { locale: "en", path: f.secondary }), /project_set_request_invalid/);
  const selecting = add({ id: 1 }, { locale: "en" });
  const stopped = assert.rejects(selecting, /project_set_scope_unavailable/);
  await requested.promise;
  await assert.rejects(add({ id: 1 }, { locale: "en" }), /project_set_folder_picker_busy/);
  await dispose();
  await stopped;
  dialogResult.resolve({ canceled: false, filePaths: [f.secondary] });
  assert.equal((await api.view(actorWindow)).folders.length, 1);
  assert.equal(handlers.size, 0);
});
