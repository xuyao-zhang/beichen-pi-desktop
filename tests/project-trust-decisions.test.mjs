import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import trust from "../electron/project-env/project-trust.cjs";

const { createProjectTrust, detectProjectResources, trustRoot } = trust;
const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };

function scratch(t) {
  const parent = fs.realpathSync.native(os.tmpdir());
  const root = fs.mkdtempSync(path.join(parent, "beichen-project-trust-"));
  t.after(() => {
    const resolved = fs.realpathSync.native(root);
    assert.equal(path.dirname(resolved), parent);
    fs.rmSync(resolved, { recursive: true, force: true });
  });
  return root;
}

function project(root, name) {
  const folder = path.join(root, name);
  fs.mkdirSync(path.join(folder, ".pi", "skills", "deploy"), { recursive: true });
  fs.writeFileSync(path.join(folder, ".pi", "skills", "deploy", "SKILL.md"), "---\nname: deploy\ndescription: Deploy\n---\nSteps\n");
  fs.mkdirSync(path.join(folder, ".pi", "prompts"), { recursive: true });
  fs.writeFileSync(path.join(folder, ".pi", "prompts", "review.md"), "Review this\n");
  fs.mkdirSync(path.join(folder, ".pi", "extensions"), { recursive: true });
  fs.writeFileSync(path.join(folder, ".pi", "extensions", "run.ts"), "export default () => {}\n");
  fs.writeFileSync(path.join(folder, ".pi", "settings.json"), JSON.stringify({ npmCommand: ["probe.cmd"], packages: ["npm:left-pad"] }));
  fs.writeFileSync(path.join(folder, ".mcp.json"), "{}");
  return fs.realpathSync.native(folder);
}

test("a folder's Pi resources are listed with what Beichen does with each, and only links inside the folder count", (t) => {
  const root = scratch(t);
  const folder = project(root, "repo");
  const resources = detectProjectResources(folder);
  assert.deepEqual(resources.map(({ id, effect }) => [id, effect]), [
    ["skills", "text"], ["prompts", "text"], ["settings", "never"], ["extensions", "never"], ["mcp-servers", "never"]]);
  // A skills folder that is a junction out of the project is ignored.
  const outside = path.join(root, "outside-skills");
  fs.mkdirSync(path.join(outside, "x"), { recursive: true });
  fs.mkdirSync(path.join(folder, ".agents"));
  fs.symlinkSync(outside, path.join(folder, ".agents", "skills"), process.platform === "win32" ? "junction" : "dir");
  assert.equal(detectProjectResources(folder).some(({ id }) => id === "agent-skills"), false);
  assert.deepEqual(detectProjectResources(path.join(root, "missing")), []);
});

test("trust is explicit, per folder and revocable, and only ever adds text resources", (t) => {
  const root = scratch(t);
  const folder = project(root, "repo");
  const plain = path.join(root, "plain");
  fs.mkdirSync(plain);
  let now = 100;
  const store = createProjectTrust({ stateDir: path.join(root, "app"), clock: () => ++now });
  assert.equal(store.view(plain).state, "none", "nothing to trust");
  const undecided = store.view(folder);
  assert.equal(undecided.state, "undecided");
  assert.deepEqual(store.piArgs(folder), [], "never trusted silently");
  assert.equal(store.decide(folder, "untrusted").state, "untrusted");
  assert.deepEqual(store.piArgs(folder), []);
  const trusted = store.decide(folder, "trusted");
  assert.equal(trusted.state, "trusted");
  const args = store.piArgs(folder);
  assert.deepEqual(args, ["--skill", path.join(folder, ".pi", "skills"), "--prompt-template", path.join(folder, ".pi", "prompts")]);
  assert.equal(args.some((value) => /extensions|settings\.json|mcp/.test(value)), false, "code and settings are never passed");
  // Another folder is unaffected; the decision survives a new store instance.
  const other = project(root, "other");
  assert.equal(store.view(other).state, "undecided");
  const reopened = createProjectTrust({ stateDir: path.join(root, "app") });
  assert.equal(reopened.view(folder).state, "trusted");
  assert.deepEqual(reopened.list().map(({ decision, path: where }) => [decision, where]), [["trusted", folder]]);
  // Revoking from Settings removes the decision; the folder asks again.
  assert.deepEqual(reopened.revoke(folder), []);
  assert.equal(store.view(folder).state, "undecided");
  assert.deepEqual(store.piArgs(folder), []);
  assert.throws(() => store.decide(folder, "always"), /project_trust_request_invalid/);
  if (process.platform === "win32") {
    store.decide(folder, "trusted");
    assert.equal(store.view(folder.toUpperCase()).state, "trusted", "Windows folders compare case-insensitively");
  }
});

test("a linked worktree inherits its repository's decision only when Git's back-link confirms it", (t) => {
  const root = scratch(t);
  const repo = project(root, "repo");
  execFileSync("git", ["-C", repo, "init", "-q", "-b", "main"], { env: gitEnv });
  execFileSync("git", ["-C", repo, "add", "."], { env: gitEnv });
  execFileSync("git", ["-C", repo, "-c", "user.name=QA", "-c", "user.email=qa@example.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "x"], { env: gitEnv });
  const worktree = path.join(root, "linked");
  execFileSync("git", ["-C", repo, "worktree", "add", "-q", worktree], { env: gitEnv });
  assert.equal(trustRoot(worktree), repo);
  const store = createProjectTrust({ stateDir: path.join(root, "app") });
  store.decide(repo, "trusted");
  assert.equal(store.view(worktree).state, "trusted");
  assert.deepEqual(store.piArgs(worktree).filter((value) => !value.startsWith("--")), [
    fs.realpathSync.native(path.join(worktree, ".pi", "skills")), fs.realpathSync.native(path.join(worktree, ".pi", "prompts"))]);
  // A repository that merely claims to be a worktree of the trusted one does not inherit its trust.
  const spoof = project(root, "spoof");
  const linkedGitdir = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(path.join(worktree, ".git"), "utf8"))[1].trim();
  fs.writeFileSync(path.join(spoof, ".git"), `gitdir: ${linkedGitdir}\n`);
  assert.equal(trustRoot(spoof), spoof);
  assert.equal(store.view(spoof).state, "undecided");
  assert.deepEqual(store.piArgs(spoof), []);
});
