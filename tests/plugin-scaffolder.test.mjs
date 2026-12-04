import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { getPluginGallery, validatePluginDraft, scaffoldPlugin } = require("../electron/plugins/scaffold.cjs");
const { validateManifest } = require("../electron/plugins/manifest.cjs");
const { createPluginRegistry } = require("../electron/plugins/registry.cjs");

function makeSandbox(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "beichen-scaffold-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return fs.realpathSync.native(dir);
}

test("curated offline gallery exposes 4 valid starter templates with clean zh/en separation", () => {
  const gallery = getPluginGallery();
  assert.equal(gallery.length, 4);
  assert.deepEqual(
    gallery.map((item) => item.kind),
    ["theme", "command", "skill", "mcp"],
  );

  const cjk = /[\u3400-\u9fff]/;
  for (const item of gallery) {
    assert.ok(!cjk.test(item.name), `English name must not contain CJK: ${item.name}`);
    assert.ok(!cjk.test(item.description), `English description must not contain CJK: ${item.description}`);
    assert.ok(cjk.test(item.nameZh), `Chinese name must contain CJK: ${item.nameZh}`);
    assert.ok(cjk.test(item.descriptionZh), `Chinese description must contain CJK: ${item.descriptionZh}`);

    const validation = validatePluginDraft(item.manifestTemplate, { appVersion: "1.9.0" });
    assert.deepEqual(validation, { valid: true, errors: [] }, `template ${item.id} must validate cleanly`);
  }
});

test("validatePluginDraft runs real manifest.cjs validator and pinpoints exact JSON pointers", () => {
  const badSyntax = validatePluginDraft("{ invalid json");
  assert.equal(badSyntax.valid, false);
  assert.equal(badSyntax.errors[0].pointer, "/");

  const badManifest = JSON.stringify({
    schemaVersion: 1,
    id: "beichen-reserved",
    version: "not-semver",
    name: "Bad Plugin",
    description: "Invalid test manifest",
    unknownExtraField: true,
    contributes: {
      themes: [
        {
          id: "low-contrast",
          label: "Low Contrast",
          mode: "dark",
          tokens: {
            "--wb-canvas": "#111111",
            "--wb-text": "#181818",
            "--wb-fail": "#ff0000",
          },
        },
      ],
      commands: [
        {
          id: "escape",
          title: "Escape",
          file: "../outside.md",
        },
      ],
      mcpServers: [
        {
          id: "srv",
          command: "node",
          args: ["server.cjs"],
        },
      ],
    },
  });

  const checked = validatePluginDraft(badManifest, { appVersion: "1.9.0" });
  assert.equal(checked.valid, false);
  const pointers = checked.errors.map((e) => e.pointer);
  assert.ok(pointers.includes("/id"), "flags reserved beichen- prefix");
  assert.ok(pointers.includes("/version"), "flags invalid semver");
  assert.ok(pointers.includes("/unknownExtraField"), "flags unknown root key");
  assert.ok(pointers.includes("/contributes/themes/0/tokens/--wb-fail"), "blocks host status token override");
  assert.ok(pointers.includes("/contributes/themes/0/tokens/--wb-text"), "flags contrast failure");
  assert.ok(pointers.includes("/contributes/commands/0/file"), "blocks ../ traversal in command file");
  assert.ok(pointers.includes("/capabilities"), "flags missing mcp.stdio capability");
});

test("scaffoldPlugin generates valid plugins for all 4 kinds and installs cleanly into registry", (t) => {
  const root = makeSandbox(t);
  const userRoot = path.join(root, "user-plugins");
  const backupRoot = path.join(root, "backups");
  const registry = createPluginRegistry({
    builtinRoot: path.join(root, "builtin-none"),
    userRoot,
    backupRoot,
    appVersion: "1.9.0",
  });

  const cases = [
    { id: "aurora-theme", name: "Aurora Theme", kind: "theme" },
    { id: "quick-commands", name: "Quick Commands", kind: "command" },
    { id: "clean-skills", name: "Clean Skills", kind: "skill" },
    { id: "flow-mcp", name: "Flow MCP Starter", kind: "mcp" },
  ];

  for (const spec of cases) {
    const result = scaffoldPlugin(spec, { userRoot, appVersion: "1.9.0", registry });
    assert.equal(result.ok, true, `scaffold ${spec.id} failed: ${result.error}`);
    assert.equal(result.id, spec.id);
    assert.ok(fs.existsSync(path.join(result.folder, "beichen-plugin.json")));

    const checked = validateManifest(result.folder, { scope: "user", appVersion: "1.9.0" });
    const errors = checked.problems.filter((p) => p.severity === "error");
    assert.deepEqual(errors, [], `scaffolded ${spec.id} must have 0 manifest errors`);
  }

  const snapshot = registry.snapshot({});
  assert.deepEqual(
    snapshot.plugins.map((p) => p.id).sort(),
    ["aurora-theme", "clean-skills", "flow-mcp", "quick-commands"],
  );

  // Reserved prefix rejected
  const reserved = scaffoldPlugin({ id: "beichen-evil", name: "Evil", kind: "theme" }, { userRoot, registry });
  assert.equal(reserved.ok, false);
});
