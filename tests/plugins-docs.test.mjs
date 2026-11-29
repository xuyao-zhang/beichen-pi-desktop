import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { validateManifest, MANIFEST } = require("../electron/plugins/manifest.cjs");

/**
 * docs/PLUGINS.md carries complete example plugins. Each file is a fenced block preceded by
 * `<!-- example: <folder>/<path> -->`. This test writes them to a temporary folder and runs the real validator, so the
 * examples in the documentation cannot drift away from what the app accepts.
 */
const doc = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "docs", "PLUGINS.md"), "utf8");
const examples = [...doc.matchAll(/<!-- example: (\S+) -->\s*```[a-z]*\r?\n([\s\S]*?)```/g)].map((match) => ({ file: match[1], body: match[2] }));

const temp = fs.realpathSync.native(os.tmpdir());

function materialize() {
  const root = fs.mkdtempSync(path.join(temp, "beichen-plugins-docs-"));
  for (const { file, body } of examples) {
    const target = path.join(root, ...file.split("/"));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, body);
  }
  return root;
}
const cleanup = (root) => {
  if (root.startsWith(temp) && path.basename(root).startsWith("beichen-plugins-docs-")) fs.rmSync(root, { recursive: true, force: true });
};

test("PLUGINS.md ships the example files it promises", () => {
  assert.deepEqual(examples.map((example) => example.file).sort(), [
    "hello-kit/beichen-plugin.json", "hello-kit/commands/hello.md", "ping-kit/beichen-plugin.json", "ping-kit/ext/index.ts",
  ]);
});

test("the declarative example validates with no errors and no warnings, and contributes what the text says", () => {
  const root = materialize();
  try {
    const result = validateManifest(path.join(root, "hello-kit"), { scope: "user", appVersion: "1.9.0" });
    assert.deepEqual(result.problems, []);
    assert.equal(result.executable, false);
    assert.equal(result.compatible, true);
    assert.deepEqual(result.commands.map((command) => command.id), ["hello"]);
    assert.match(result.commands[0].body, /\$ARGUMENTS/);
    assert.deepEqual(result.keybindings, [{ command: "hello", key: "ctrl+shift+h" }]);
    assert.deepEqual(result.themes.map((theme) => [theme.id, theme.mode]), [["harbor", "light"]]);
    assert.deepEqual(result.settings.map((setting) => setting.key), ["tone"]);
    assert.deepEqual(result.name, { en: "Hello kit", zh: "问候工具包" });
  } finally { cleanup(root); }
});

test("the executable example validates, is marked executable and declares what it needs", () => {
  const root = materialize();
  try {
    const result = validateManifest(path.join(root, "ping-kit"), { scope: "user", appVersion: "1.9.0" });
    assert.deepEqual(result.problems, []);
    assert.equal(result.executable, true);
    assert.deepEqual(result.capabilities, ["fs.read.workspace"]);
    assert.deepEqual(result.extensions.map((extension) => [extension.id, extension.tools]), [["ping", ["ping_kit_pong"]]]);
  } finally { cleanup(root); }
});

test("the documented rules are enforced: the examples fail when they break them", () => {
  const root = materialize();
  try {
    const folder = path.join(root, "ping-kit");
    const manifestPath = path.join(folder, MANIFEST);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    // Executable content without capabilities is refused.
    fs.writeFileSync(manifestPath, JSON.stringify({ ...manifest, capabilities: undefined }));
    assert.ok(validateManifest(folder, { scope: "user", appVersion: "1.9.0" }).problems.some((problem) => problem.severity === "error" && problem.pointer === "/capabilities"));
    // The built-in prefix is reserved.
    fs.writeFileSync(manifestPath, JSON.stringify({ ...manifest, id: "beichen-ping" }));
    assert.ok(validateManifest(folder, { scope: "user", appVersion: "1.9.0" }).problems.some((problem) => problem.pointer === "/id"));
    // A protected key cannot be bound, and Ctrl+Alt only warns.
    const hello = path.join(root, "hello-kit");
    const helloPath = path.join(hello, MANIFEST);
    const helloManifest = JSON.parse(fs.readFileSync(helloPath, "utf8"));
    fs.writeFileSync(helloPath, JSON.stringify({ ...helloManifest, contributes: { ...helloManifest.contributes, keybindings: [{ command: "hello", key: "ctrl+k" }] } }));
    assert.ok(validateManifest(hello, { scope: "user", appVersion: "1.9.0" }).problems.some((problem) => problem.severity === "error" && /protected/.test(problem.message)));
    fs.writeFileSync(helloPath, JSON.stringify({ ...helloManifest, contributes: { ...helloManifest.contributes, keybindings: [{ command: "hello", key: "ctrl+alt+h" }] } }));
    const altgr = validateManifest(hello, { scope: "user", appVersion: "1.9.0" }).problems;
    assert.ok(altgr.some((problem) => problem.severity === "warning" && /AltGr/.test(problem.message)));
    assert.deepEqual(altgr.filter((problem) => problem.severity === "error"), []);
  } finally { cleanup(root); }
});
