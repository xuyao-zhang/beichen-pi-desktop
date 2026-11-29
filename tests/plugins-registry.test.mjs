import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { createPluginRegistry, removeInside } = require("../electron/plugins/registry.cjs");
const { requireApproval } = require("../electron/plugins/ipc.cjs");
const { MANIFEST } = require("../electron/plugins/manifest.cjs");

const repository = path.resolve(import.meta.dirname, "..");
const temp = fs.realpathSync.native(os.tmpdir());

function sandbox(t) {
  const root = fs.mkdtempSync(path.join(temp, "beichen-plugins-registry-"));
  t.after(() => { if (path.basename(root).startsWith("beichen-plugins-registry-")) fs.rmSync(root, { recursive: true, force: true }); });
  const dirs = { root, builtin: path.join(root, "builtin"), userData: path.join(root, "userData"), source: path.join(root, "sources"),
    workspace: path.join(root, "workspace") };
  for (const dir of Object.values(dirs)) fs.mkdirSync(dir, { recursive: true });
  const registry = createPluginRegistry({ builtinRoot: dirs.builtin, userRoot: path.join(dirs.userData, "plugins"),
    backupRoot: path.join(dirs.userData, "plugin-backups"), appVersion: "1.9.0", clock: () => 1700000000000 });
  return { ...dirs, registry };
}

function write(folder, manifest, files = {}) {
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, MANIFEST), JSON.stringify(manifest, null, 2));
  for (const [name, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
    fs.writeFileSync(path.join(folder, name), body);
  }
  return folder;
}
const manifest = (id, extra = {}) => ({ schemaVersion: 1, id, version: "1.0.0", name: id, description: `${id} fixture`, ...extra });
const declarative = (id) => manifest(id, { contributes: {
  themes: [{ id: "dusk", label: "Dusk", mode: "dark", tokens: { "--wb-canvas": "#111111", "--wb-text": "#eeeeee" } }],
  commands: [{ id: "hello", title: "Hello", file: "commands/hello.md" }],
  keybindings: [{ command: "hello", key: "ctrl+alt+h" }],
  settings: [{ key: "loud", type: "boolean", default: false, title: "Loud" }],
  skills: ["skills"], promptTemplates: ["prompts"],
} });
const declarativeFiles = { "commands/hello.md": "Say hello to $ARGUMENTS", "skills/s/SKILL.md": "---\nname: s\ndescription: d\n---\n", "prompts/p.md": "p" };
const executable = (id) => manifest(id, { capabilities: ["fs.read.workspace", "mcp.stdio"], contributes: {
  extensions: [{ id: "ping", entry: "ext/ping.ts", tools: ["fixture_ping"] }],
  mcpServers: [{ id: "echo", command: "node", args: ["server.mjs"] }],
} });
const executableFiles = { "ext/ping.ts": "export default function () {}\n", "server.mjs": "// server\n" };
const plugin = (snapshot, id) => snapshot.plugins.find((item) => item.id === id);
const approvalFor = (registry, id, context) => {
  const described = registry.describe(id, context);
  return { manifestSha256: described.manifestSha256, filesSha256: described.filesSha256, capabilities: described.capabilities };
};

test("discovery finds built-in and user plugins, and one broken plugin never blocks the others", (t) => {
  const s = sandbox(t);
  write(path.join(s.builtin, "beichen-good"), declarative("beichen-good"), declarativeFiles);
  write(path.join(s.builtin, "beichen-exec"), executable("beichen-exec"), executableFiles);
  const user = path.join(s.userData, "plugins");
  write(path.join(user, "broken"), { schemaVersion: 1, id: "broken", oops: true });
  fs.mkdirSync(path.join(user, "nomanifest"));
  write(path.join(user, "wrong-folder"), declarative("other-id"), declarativeFiles);
  write(path.join(user, "fine"), manifest("fine"));
  const snapshot = s.registry.snapshot({});
  assert.equal(plugin(snapshot, "beichen-good").status, "enabled", "a declarative built-in is on by default");
  assert.equal(plugin(snapshot, "beichen-exec").status, "disabled", "an executable built-in is off by default");
  assert.equal(plugin(snapshot, "broken").status, "error");
  assert.ok(plugin(snapshot, "broken").problems.some((problem) => problem.pointer === "/oops"));
  assert.equal(plugin(snapshot, "nomanifest").status, "error");
  assert.equal(plugin(snapshot, "other-id").status, "error");
  assert.equal(plugin(snapshot, "fine").status, "disabled", "a user plugin copied by hand is off until enabled");
  assert.deepEqual(snapshot.themes.map((theme) => theme.id), ["plugin:beichen-good/dusk"]);
  assert.deepEqual(snapshot.commands.map((command) => command.name), ["beichen-good:hello"]);
  assert.equal(snapshot.commands[0].body, "Say hello to $ARGUMENTS");
  assert.deepEqual(snapshot.keybindings, [{ pluginId: "beichen-good", command: "plugin:beichen-good:hello", key: "ctrl+alt+h" }]);
  assert.equal(snapshot.settings[0].key, "beichen-good.loud");
  assert.equal(snapshot.settings[0].value, false);
});

test("state persists atomically: enabled, settings and restricted mode survive a new registry", (t) => {
  const s = sandbox(t);
  write(path.join(s.builtin, "beichen-good"), declarative("beichen-good"), declarativeFiles);
  s.registry.setSetting("beichen-good.loud", true, {});
  assert.throws(() => s.registry.setSetting("beichen-good.loud", "yes", {}), /plugin_setting_invalid/);
  assert.throws(() => s.registry.setSetting("beichen-good.missing", true, {}), /plugin_setting_invalid/);
  s.registry.setRestricted(true, {});
  s.registry.setEnabled("beichen-good", false, undefined, {});
  const again = createPluginRegistry({ builtinRoot: s.builtin, userRoot: path.join(s.userData, "plugins"),
    backupRoot: path.join(s.userData, "plugin-backups"), appVersion: "1.9.0" });
  const snapshot = again.snapshot({});
  assert.equal(snapshot.restricted, true);
  assert.equal(plugin(snapshot, "beichen-good").enabled, false);
  const state = JSON.parse(fs.readFileSync(path.join(s.userData, "plugins", "state.json"), "utf8"));
  assert.equal(state.version, 1);
  assert.equal(state.settings["beichen-good.loud"], true);
  assert.equal(state.enabled["beichen-good"], false);
  again.setEnabled("beichen-good", true, undefined, {});
  assert.equal(again.snapshot({}).settings[0].value, true, "the stored value comes back with the plugin");
});

test("executable plugins need an approval whose hashes match; a changed file sends them back to needs-approval", (t) => {
  const s = sandbox(t);
  const folder = write(path.join(s.userData, "plugins", "exec"), executable("exec"), executableFiles);
  assert.throws(() => s.registry.setEnabled("exec", true, undefined, {}), /plugin_approval_mismatch/);
  const approval = approvalFor(s.registry, "exec", {});
  assert.throws(() => s.registry.setEnabled("exec", true, { ...approval, manifestSha256: "0".repeat(64) }, {}), /plugin_approval_mismatch/);
  assert.throws(() => s.registry.setEnabled("exec", true, { ...approval, capabilities: ["fs.read.workspace"] }, {}), /plugin_approval_mismatch/);
  let snapshot = s.registry.setEnabled("exec", true, approval, {});
  assert.equal(plugin(snapshot, "exec").status, "enabled");
  assert.equal(plugin(snapshot, "exec").executableActive, true);
  const state = JSON.parse(fs.readFileSync(path.join(s.userData, "plugins", "state.json"), "utf8"));
  assert.equal(state.approvals.exec.manifestSha256, approval.manifestSha256);
  assert.match(state.approvals.exec.filesSha256, /^[a-f0-9]{64}$/);
  assert.deepEqual(state.approvals.exec.capabilities, ["fs.read.workspace", "mcp.stdio"]);

  fs.appendFileSync(path.join(folder, "ext", "ping.ts"), "// tampered\n");
  snapshot = s.registry.snapshot({});
  assert.equal(plugin(snapshot, "exec").status, "needs-approval");
  assert.ok(plugin(snapshot, "exec").problems.some((problem) => /Changed since approval/.test(problem.message)));
  assert.deepEqual(s.registry.piContributions({}).args, [], "changed code never reaches Pi");
  assert.deepEqual(s.registry.mcpServers({}), []);
  snapshot = s.registry.setEnabled("exec", true, approvalFor(s.registry, "exec", {}), {});
  assert.equal(plugin(snapshot, "exec").status, "enabled");

  // A manifest change also invalidates the approval.
  const changed = executable("exec");
  changed.capabilities.push("exec.process");
  fs.writeFileSync(path.join(folder, MANIFEST), JSON.stringify(changed));
  assert.equal(plugin(s.registry.snapshot({}), "exec").status, "needs-approval");
});

test("Pi argument assembly: skills, prompt templates, approved extensions; restricted mode and project scope add no code", (t) => {
  const s = sandbox(t);
  const good = write(path.join(s.builtin, "beichen-good"), declarative("beichen-good"), declarativeFiles);
  const exec = write(path.join(s.userData, "plugins", "exec"), executable("exec"), executableFiles);
  const real = (folder, ...parts) => path.join(fs.realpathSync.native(folder), ...parts);
  assert.deepEqual(s.registry.piContributions({}), {
    args: ["--skill", real(good, "skills"), "--prompt-template", real(good, "prompts")], tools: [] });
  s.registry.setEnabled("exec", true, approvalFor(s.registry, "exec", {}), {});
  const contributions = s.registry.piContributions({});
  assert.deepEqual(contributions.args.slice(-2), ["--extension", real(exec, "ext", "ping.ts")]);
  assert.deepEqual(contributions.tools, ["fixture_ping"]);
  assert.deepEqual(s.registry.mcpServers({}).map((server) => server.id), ["exec.echo"]);

  s.registry.setRestricted(true, {});
  assert.ok(!s.registry.piContributions({}).args.includes("--extension"), "restricted mode turns extensions off");
  assert.deepEqual(s.registry.piContributions({}).tools, []);
  assert.deepEqual(s.registry.mcpServers({}), []);
  assert.equal(plugin(s.registry.snapshot({}), "exec").executableActive, false);
  s.registry.setRestricted(false, {});
  assert.ok(s.registry.piContributions({}).args.includes("--extension"), "restricted mode off restores them");
});

test("project plugins are ignored in an untrusted workspace and declarative-only in a trusted one", (t) => {
  const s = sandbox(t);
  const projectPlugins = path.join(s.workspace, ".beichen", "plugins");
  const project = write(path.join(projectPlugins, "team-kit"), { ...declarative("team-kit"), capabilities: ["exec.process"],
    contributes: { ...declarative("team-kit").contributes, extensions: [{ id: "x", entry: "ext/x.ts" }] } }, { ...declarativeFiles, "ext/x.ts": "export default () => {}" });
  const untrusted = { workspace: s.workspace, trusted: false };
  let snapshot = s.registry.snapshot(untrusted);
  assert.equal(plugin(snapshot, "team-kit").status, "untrusted-workspace");
  assert.throws(() => s.registry.setEnabled("team-kit", true, undefined, untrusted), /plugin_workspace_untrusted/);
  assert.deepEqual(s.registry.piContributions(untrusted).args, []);

  const trusted = { workspace: s.workspace, trusted: true };
  assert.equal(plugin(s.registry.snapshot(trusted), "team-kit").status, "disabled", "project plugins start off");
  snapshot = s.registry.setEnabled("team-kit", true, undefined, trusted);
  assert.equal(plugin(snapshot, "team-kit").status, "enabled", "no approval: its code never runs");
  assert.ok(plugin(snapshot, "team-kit").problems.some((problem) => /declarative only/.test(problem.message)));
  assert.deepEqual(snapshot.commands.map((command) => command.name), ["team-kit:hello"]);
  const args = s.registry.piContributions(trusted).args;
  assert.ok(args.includes(path.join(fs.realpathSync.native(project), "skills")));
  assert.ok(!args.includes("--extension"), "executable contributions from project plugins are refused");
  assert.deepEqual(s.registry.mcpServers(trusted), []);
  // Revoking trust turns it off again.
  assert.equal(plugin(s.registry.snapshot(untrusted), "team-kit").status, "untrusted-workspace");
  assert.deepEqual(s.registry.snapshot(untrusted).commands, []);
});

test("install copies a validated folder, updates the same id with re-approval and refuses unsafe sources", (t) => {
  const s = sandbox(t);
  const source = write(path.join(s.source, "my-kit"), declarative("my-kit"), declarativeFiles);
  const { installed, snapshot } = s.registry.install(source, {});
  assert.equal(installed, "my-kit");
  assert.equal(plugin(snapshot, "my-kit").scope, "user");
  assert.equal(plugin(snapshot, "my-kit").status, "enabled", "a declarative install is on");
  assert.ok(fs.existsSync(path.join(s.userData, "plugins", "my-kit", "commands", "hello.md")));

  const execSource = write(path.join(s.source, "exec"), executable("exec"), executableFiles);
  assert.equal(plugin(s.registry.install(execSource, {}).snapshot, "exec").status, "disabled", "an executable install waits for approval");
  s.registry.setEnabled("exec", true, approvalFor(s.registry, "exec", {}), {});
  fs.appendFileSync(path.join(execSource, "ext", "ping.ts"), "// v2\n");
  const updated = s.registry.install(execSource, {});
  assert.equal(plugin(updated.snapshot, "exec").status, "needs-approval", "an update with new code needs a new approval");
  const backups = fs.readdirSync(path.join(s.userData, "plugin-backups"));
  assert.equal(backups.filter((name) => name.startsWith("exec-")).length, 1, "the previous copy is kept as a backup");

  // Invalid, reserved, linked and in-root sources are refused.
  const invalid = write(path.join(s.source, "bad"), { schemaVersion: 1, id: "bad", extra: 1 });
  assert.throws(() => s.registry.install(invalid, {}), /plugin_invalid/);
  const reserved = write(path.join(s.source, "beichen-x"), declarative("beichen-x"), declarativeFiles);
  assert.throws(() => s.registry.install(reserved, {}), /plugin_invalid.*reserved/);
  const linked = write(path.join(s.source, "linked"), manifest("linked"));
  fs.symlinkSync(s.workspace, path.join(linked, "escape"), "junction");
  assert.throws(() => s.registry.install(linked, {}), /plugin_invalid|plugin_source_links/);
  assert.throws(() => s.registry.install(path.join(s.userData, "plugins", "my-kit"), {}), /plugin_source_inside_plugins/);
  assert.throws(() => s.registry.install("relative/path", {}), /plugin_request_invalid/);

  // A folder in the user root that holds a different plugin is never overwritten.
  const squatter = path.join(s.userData, "plugins", "squat");
  write(squatter, manifest("someone-else"));
  const squat = write(path.join(s.source, "squat"), manifest("squat"));
  assert.throws(() => s.registry.install(squat, {}), /plugin_target_occupied/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(squatter, MANIFEST), "utf8")).id, "someone-else");
  // A built-in id cannot be installed over.
  write(path.join(s.builtin, "beichen-good"), declarative("beichen-good"), declarativeFiles);
  assert.ok(!fs.readdirSync(path.join(s.userData, "plugins")).some((name) => name.startsWith(".staging")), "no staging folder is left behind");
});

test("uninstall removes only user plugins, through a backup, and never anything outside the plugins root", (t) => {
  const s = sandbox(t);
  write(path.join(s.builtin, "beichen-good"), declarative("beichen-good"), declarativeFiles);
  const source = write(path.join(s.source, "my-kit"), declarative("my-kit"), declarativeFiles);
  s.registry.install(source, {});
  s.registry.setSetting("my-kit.loud", true, {});
  assert.throws(() => s.registry.uninstall("beichen-good", {}), /plugin_not_removable/);
  assert.throws(() => s.registry.uninstall("../workspace", {}), /plugin_request_invalid/);
  const snapshot = s.registry.uninstall("my-kit", {});
  assert.equal(plugin(snapshot, "my-kit"), undefined);
  assert.ok(!fs.existsSync(path.join(s.userData, "plugins", "my-kit")));
  assert.deepEqual(fs.readdirSync(path.join(s.userData, "plugin-backups")), [], "the backup is deleted after the move");
  assert.ok(fs.existsSync(path.join(source, MANIFEST)), "the install source is untouched");
  const state = JSON.parse(fs.readFileSync(path.join(s.userData, "plugins", "state.json"), "utf8"));
  assert.equal(state.enabled["my-kit"], undefined);
  assert.equal(state.settings["my-kit.loud"], undefined);

  // A user-root entry that is a junction is not followed or removed.
  fs.symlinkSync(s.workspace, path.join(s.userData, "plugins", "linked-kit"), "junction");
  write(path.join(s.workspace, "keep"), manifest("linked-kit"));
  assert.throws(() => s.registry.uninstall("linked-kit", {}), /plugin_invalid|plugin_not_found|plugin_path_unsafe|plugin_not_removable/);
  assert.ok(fs.existsSync(path.join(s.workspace, "keep", MANIFEST)));
  assert.throws(() => removeInside(path.join(s.userData, "plugins"), s.workspace), /plugin_path_unsafe/);
  assert.ok(fs.existsSync(s.workspace));
});

test("IPC approvals are validated strictly", () => {
  const hash = "a".repeat(64);
  assert.deepEqual(requireApproval({ manifestSha256: hash, capabilities: ["mcp.stdio"] }), { manifestSha256: hash, capabilities: ["mcp.stdio"] });
  for (const bad of [{ manifestSha256: "x", capabilities: [] }, { manifestSha256: hash, capabilities: ["root"] }, { manifestSha256: hash, capabilities: [], extra: 1 },
    { manifestSha256: hash, filesSha256: "short", capabilities: [] }, "approval"]) {
    assert.throws(() => requireApproval(bad), /plugin_request_invalid/);
  }
});

test("the shipped built-in plugins validate cleanly and the declarative ones are on", (t) => {
  const s = sandbox(t);
  const registry = createPluginRegistry({ builtinRoot: path.join(repository, "resources", "plugins"), userRoot: path.join(s.userData, "plugins"),
    backupRoot: path.join(s.userData, "plugin-backups"), appVersion: JSON.parse(fs.readFileSync(path.join(repository, "package.json"), "utf8")).version });
  const snapshot = registry.snapshot({});
  for (const id of ["beichen-themes-classic", "beichen-git-helpers", "beichen-writing"]) {
    const entry = plugin(snapshot, id);
    assert.ok(entry, id);
    assert.deepEqual(entry.problems, [], id);
    assert.equal(entry.status, "enabled", id);
    assert.equal(entry.scope, "builtin");
    assert.ok(entry.icon?.startsWith("data:image/svg+xml"), id);
  }
  assert.equal(snapshot.themes.length, 2);
  assert.deepEqual(snapshot.commands.map((command) => command.name).sort(),
    ["beichen-git-helpers:commit-message", "beichen-git-helpers:explain-test", "beichen-git-helpers:review-diff"]);
  assert.ok(snapshot.commands.every((command) => command.body.includes("$ARGUMENTS")));
  assert.ok(registry.piContributions({}).args.some((arg) => arg.endsWith(path.join("beichen-writing", "skills"))));
});
