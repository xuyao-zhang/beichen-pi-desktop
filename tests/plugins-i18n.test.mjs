// Localized manifest text: string or { en, zh }, validated strictly and resolved per locale in the UI.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { localizeSnapshot, localizedText } from "../src/plugins/localize.ts";

const require = createRequire(import.meta.url);
const { validateManifest, MANIFEST } = require("../electron/plugins/manifest.cjs");
const { createPluginRegistry } = require("../electron/plugins/registry.cjs");

const repository = path.resolve(import.meta.dirname, "..");
const temp = fs.realpathSync.native(os.tmpdir());
function sandbox(t) {
  const root = fs.mkdtempSync(path.join(temp, "beichen-plugins-i18n-"));
  t.after(() => { if (path.basename(root).startsWith("beichen-plugins-i18n-")) fs.rmSync(root, { recursive: true, force: true }); });
  return root;
}
function write(folder, manifest, files = {}) {
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, MANIFEST), JSON.stringify(manifest));
  for (const [name, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
    fs.writeFileSync(path.join(folder, name), body);
  }
  return folder;
}
const errors = (result) => result.problems.filter((problem) => problem.severity === "error").map((problem) => problem.pointer).sort();
const localizedKit = {
  schemaVersion: 1, id: "kit", version: "1.0.0", name: { en: "Review kit", zh: "审查工具" }, description: { en: "Review helpers", zh: "审查助手" },
  contributes: {
    themes: [{ id: "dusk", label: { en: "Dusk", zh: "黄昏" }, mode: "dark", tokens: { "--wb-canvas": "#101114" } }],
    commands: [{ id: "review", title: { en: "Review", zh: "审查" }, description: { zh: "只有中文说明" }, file: "review.md" }],
    keybindings: [{ command: "review", key: "ctrl+alt+r" }],
    settings: [{ key: "tone", type: "boolean", default: false, title: { en: "Formal tone", zh: "正式语气" }, description: "Plain string" }],
  },
};

test("display fields accept a string or { en, zh }, strictly", (t) => {
  const root = sandbox(t);
  assert.deepEqual(errors(validateManifest(write(path.join(root, "kit"), localizedKit, { "review.md": "Review $ARGUMENTS" }))), []);
  const bad = validateManifest(write(path.join(root, "bad"), { ...localizedKit, id: "bad",
    name: { en: "", zh: "名" }, description: { fr: "Bonjour" },
    contributes: { themes: [{ id: "a", label: {}, mode: "dark", tokens: { "--wb-canvas": "#101114" } }],
      commands: [{ id: "c", title: ["x"], file: "c.md" }] } }, { "c.md": "c" }));
  assert.deepEqual(errors(bad), ["/contributes/commands/0/title", "/contributes/themes/0/label", "/description", "/description/fr",
    "/name/en"]);
});

test("the snapshot keeps English-first strings and the per-language map; the UI resolves per locale", (t) => {
  const root = sandbox(t);
  write(path.join(root, "user", "kit"), localizedKit, { "review.md": "Review $ARGUMENTS" });
  const registry = createPluginRegistry({ builtinRoot: path.join(root, "none"), userRoot: path.join(root, "user"), backupRoot: path.join(root, "backup"), appVersion: "1.9.0" });
  registry.setEnabled("kit", true, undefined, {});
  const raw = registry.snapshot({});
  const plugin = raw.plugins[0];
  assert.equal(plugin.name, "Review kit");
  assert.deepEqual(plugin.i18n.name, { en: "Review kit", zh: "审查工具" });
  assert.equal(raw.themes[0].label, "Dusk", "the theme's own name, not the plugin name");
  assert.equal(raw.commands[0].description, "只有中文说明", "falls back to the language that exists");

  const zh = localizeSnapshot(raw, "zh");
  assert.equal(zh.plugins[0].name, "审查工具");
  assert.equal(zh.plugins[0].description, "审查助手");
  assert.equal(zh.themes[0].label, "黄昏");
  assert.equal(zh.commands[0].title, "审查");
  assert.equal(zh.settings[0].title, "正式语气");
  assert.equal(zh.settings[0].description, "Plain string");
  assert.equal(zh.plugins[0].inventory.find((item) => item.kind === "command").label, "审查");
  const en = localizeSnapshot(zh, "en");
  assert.equal(en.plugins[0].name, "Review kit", "resolving again for another locale works (idempotent)");
  assert.equal(en.commands[0].description, "只有中文说明", "en falls back to zh");
  const binding = en.plugins[0].inventory.find((item) => item.kind === "keybinding");
  assert.deepEqual([binding.key, binding.command], ["ctrl+alt+r", "review"]);
  assert.equal(localizedText({ zh: "仅中文" }, "en"), "仅中文");
  assert.equal(localizedText("plain", "zh"), "plain");
});

test("built-in plugins show one language per locale", (t) => {
  const root = sandbox(t);
  const registry = createPluginRegistry({ builtinRoot: path.join(repository, "resources", "plugins"), userRoot: path.join(root, "user"),
    backupRoot: path.join(root, "backup"), appVersion: JSON.parse(fs.readFileSync(path.join(repository, "package.json"), "utf8")).version });
  const raw = registry.snapshot({});
  const cjk = /[㐀-鿿]/;
  for (const locale of ["en", "zh"]) {
    const snapshot = localizeSnapshot(raw, locale);
    const texts = [
      ...snapshot.plugins.filter((plugin) => plugin.scope === "builtin").flatMap((plugin) => [plugin.name, plugin.description]),
      ...snapshot.themes.map((theme) => theme.label),
      ...snapshot.commands.flatMap((command) => [command.title, command.description ?? ""]),
    ];
    for (const text of texts) {
      if (locale === "en") assert.ok(!cjk.test(text), `English UI shows Chinese: ${text}`);
      else assert.ok(cjk.test(text) && !/ · /.test(text), `Chinese UI text: ${text}`);
    }
  }
  assert.deepEqual(localizeSnapshot(raw, "en").themes.map((theme) => theme.label).sort(), ["Linen", "Midnight Contrast"]);
  assert.deepEqual(localizeSnapshot(raw, "zh").themes.map((theme) => theme.label).sort(), ["亚麻", "子夜高对比"].sort());
  for (const plugin of raw.plugins) assert.ok(!/stroke="#(?!000)|fill="#(?!000)/.test(Buffer.from(plugin.icon.split(",")[1], "base64").toString()),
    `${plugin.id} icon is monochrome`);
});
