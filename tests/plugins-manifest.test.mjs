import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { validateManifest, safeColour, normalizeKey, MANIFEST } = require("../electron/plugins/manifest.cjs");
const { satisfies, validRange, parseVersion } = require("../electron/plugins/semver.cjs");

const temp = fs.realpathSync.native(os.tmpdir());
function fixture(manifest, files = {}) {
  const root = fs.mkdtempSync(path.join(temp, "beichen-plugins-manifest-"));
  const folder = path.join(root, typeof manifest.id === "string" ? manifest.id : "plugin");
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, MANIFEST), typeof manifest === "string" ? manifest : JSON.stringify(manifest, null, 2));
  for (const [name, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
    fs.writeFileSync(path.join(folder, name), body);
  }
  return { root, folder };
}
const cleanup = (root) => { if (root.startsWith(temp) && path.basename(root).startsWith("beichen-plugins-manifest-")) fs.rmSync(root, { recursive: true, force: true }); };
const base = (extra = {}) => ({ schemaVersion: 1, id: "night-ink", version: "1.2.0", name: "Night Ink", description: "A fixture plugin", ...extra });
const errors = (result) => result.problems.filter((problem) => problem.severity === "error");
const pointers = (result) => errors(result).map((problem) => problem.pointer);

test("a complete manifest validates and resolves every contribution", (t) => {
  const { root, folder } = fixture(base({
    author: { name: "QA", url: "https://example.com" }, homepage: "https://example.com/night-ink", icon: "icon.svg",
    hostVersion: ">=1.9.0 <2.0.0", capabilities: ["fs.read.workspace", "net.host:api.example.com"],
    contributes: {
      themes: [{ id: "ink", label: "Ink", mode: "dark", tokens: { "--wb-canvas": "#101112", "--wb-text": "rgb(230 232 238)" } }],
      commands: [{ id: "review", title: "Review", description: "Review the diff", argumentHint: "[path]", file: "commands/review.md" }],
      promptTemplates: ["prompts"], skills: ["skills"],
      keybindings: [{ command: "review", key: "Ctrl+Alt+R" }],
      settings: [{ key: "tone", type: "enum", enum: ["neutral", "formal"], default: "neutral", title: "Tone" }],
      extensions: [{ id: "ping", entry: "ext/ping.ts", tools: ["night_ping"] }],
      mcpServers: [],
    },
  }), {
    "icon.svg": "<svg xmlns='http://www.w3.org/2000/svg'/>", "commands/review.md": "\uFEFFReview $ARGUMENTS\r\n",
    "prompts/fix.md": "Fix it", "skills/ink/SKILL.md": "---\nname: ink\ndescription: d\n---\nbody", "ext/ping.ts": "export default () => {};",
  });
  t.after(() => cleanup(root));
  const result = validateManifest(folder, { scope: "user", appVersion: "1.9.0" });
  assert.deepEqual(errors(result), []);
  assert.equal(result.executable, true);
  assert.equal(result.commands[0].body, "Review $ARGUMENTS");
  assert.equal(result.keybindings[0].key, "ctrl+alt+r");
  assert.equal(result.themes[0].tokens["--wb-text"], "rgb(230 232 238)");
  assert.match(result.icon, /^data:image\/svg\+xml;base64,/);
  assert.equal(result.extensions[0].tools[0], "night_ping");
  assert.equal(result.skills[0], path.join(fs.realpathSync.native(folder), "skills"));
  assert.match(result.manifestSha256, /^[a-f0-9]{64}$/);
  assert.ok(result.inventory.some((item) => item.kind === "command" && item.path === "commands/review.md"));
});

test("unknown keys are errors with a JSON pointer, at the top level and inside contributions", (t) => {
  const { root, folder } = fixture(base({ colour: "red", contributes: { themes: [{ id: "a", label: "A", mode: "dark", tokens: { "--wb-text": "#fff" }, extra: 1 }], panels: [] } }));
  t.after(() => cleanup(root));
  const result = validateManifest(folder, { appVersion: "1.9.0" });
  assert.deepEqual(pointers(result).sort(), ["/colour", "/contributes/panels", "/contributes/themes/0/extra"]);
});

test("ids are checked and the beichen- prefix is reserved for built-ins", (t) => {
  const bad = fixture(base({ id: "Bad_Id" }));
  const reserved = fixture(base({ id: "beichen-fake" }));
  t.after(() => { cleanup(bad.root); cleanup(reserved.root); });
  assert.deepEqual(pointers(validateManifest(bad.folder)), ["/id"]);
  assert.deepEqual(pointers(validateManifest(reserved.folder, { scope: "user" })), ["/id"]);
  assert.match(errors(validateManifest(reserved.folder, { scope: "user" }))[0].message, /reserved/);
  assert.deepEqual(errors(validateManifest(reserved.folder, { scope: "builtin" })), []);
});

test("required fields, semver and schemaVersion", (t) => {
  const { root, folder } = fixture({ schemaVersion: 2, id: "x1", version: "1.0", name: "" });
  t.after(() => cleanup(root));
  assert.deepEqual(pointers(validateManifest(folder)).sort(), ["/description", "/name", "/schemaVersion", "/version"]);
});

test("paths may not leave the plugin folder by .., absolute paths, symlinks or junctions", (t) => {
  const { root, folder } = fixture(base({ contributes: {
    commands: [
      { id: "up", title: "Up", file: "../outside.md" },
      { id: "abs", title: "Abs", file: "C:/Windows/win.ini" },
      { id: "link", title: "Link", file: "linked/outside.md" },
    ],
    skills: ["junction"],
  } }), { "commands/ok.md": "ok" });
  t.after(() => cleanup(root));
  const outside = path.join(root, "outside");
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "outside.md"), "secret");
  fs.writeFileSync(path.join(root, "outside.md"), "secret");
  fs.symlinkSync(outside, path.join(folder, "linked"), "junction");
  fs.symlinkSync(outside, path.join(folder, "junction"), "junction");
  const result = validateManifest(folder, { appVersion: "1.9.0" });
  const found = pointers(result);
  for (const pointer of ["/contributes/commands/0/file", "/contributes/commands/1/file", "/contributes/commands/2/file", "/contributes/skills/0"]) {
    assert.ok(found.includes(pointer), pointer + " in " + found.join(","));
  }
  // The folder itself holds links that leave it.
  assert.ok(errors(result).some((problem) => problem.pointer === "" && /leave/.test(problem.message)));
  assert.equal(result.commands.length, 0);
});

test("a file symlink that escapes is refused (when the OS allows creating one)", (t) => {
  const { root, folder } = fixture(base({ contributes: { commands: [{ id: "a", title: "A", file: "commands/a.md" }] } }));
  t.after(() => cleanup(root));
  fs.writeFileSync(path.join(root, "secret.md"), "secret");
  fs.mkdirSync(path.join(folder, "commands"));
  try { fs.symlinkSync(path.join(root, "secret.md"), path.join(folder, "commands", "a.md"), "file"); }
  catch { t.skip("symbolic links need Developer Mode or elevation on this machine"); return; }
  assert.ok(pointers(validateManifest(folder)).includes("/contributes/commands/0/file"));
});

test("theme tokens: allow-list and CSS value sanitising", (t) => {
  const { root, folder } = fixture(base({ contributes: { themes: [{ id: "t", label: "T", mode: "light", tokens: {
    "--wb-canvas": "url(https://evil.example/x.png)", "--wb-text": "expression(alert(1))", "--wb-raised": "#fff; background: red",
    "--not-a-token": "#ffffff", "--wb-muted": "hsl(30 10% 25%)",
  } }] } }));
  t.after(() => cleanup(root));
  const result = validateManifest(folder);
  assert.deepEqual(pointers(result).sort(), ["/contributes/themes/0/tokens/--not-a-token", "/contributes/themes/0/tokens/--wb-canvas",
    "/contributes/themes/0/tokens/--wb-raised", "/contributes/themes/0/tokens/--wb-text"]);
  for (const value of ["#abc", "#aabbcc", "#aabbccdd", "rgb(1 2 3)", "rgba(1, 2, 3, 0.5)", "hsl(200 50% 40% / 80%)", "oklch(0.7 0.1 200)"]) {
    assert.equal(safeColour(value), true, value);
  }
  for (const value of ["url(x)", "rgb(url(x))", "red", "var(--wb-text)", "#ggg", "rgb(1 2 3);", "rgb(1,2,3)/*x*/", "\\72 gb(1 2 3)"]) {
    assert.equal(safeColour(value), false, value);
  }
});

test("executable contributions require capabilities; MCP servers require mcp.stdio", (t) => {
  const ext = fixture(base({ contributes: { extensions: [{ id: "e", entry: "e.ts" }] } }), { "e.ts": "export default () => {}" });
  const mcp = fixture(base({ capabilities: ["exec.process"], contributes: { mcpServers: [{ id: "s", command: "node", args: ["s.mjs"] }] } }));
  t.after(() => { cleanup(ext.root); cleanup(mcp.root); });
  assert.deepEqual(pointers(validateManifest(ext.folder)), ["/capabilities"]);
  const mcpResult = validateManifest(mcp.folder);
  assert.deepEqual(pointers(mcpResult), ["/capabilities"]);
  assert.match(errors(mcpResult)[0].message, /mcp\.stdio/);
});

test("hostVersion is checked against the app version", (t) => {
  const { root, folder } = fixture(base({ hostVersion: ">=2.0.0" }));
  t.after(() => cleanup(root));
  const result = validateManifest(folder, { appVersion: "1.9.0" });
  assert.equal(result.compatible, false);
  assert.deepEqual(pointers(result), ["/hostVersion"]);
  assert.equal(validateManifest(folder, { appVersion: "2.1.0" }).compatible, true);
});

test("command files must be UTF-8 Markdown and keybindings must name the plugin's commands", (t) => {
  const { root, folder } = fixture(base({ contributes: {
    commands: [{ id: "bin", title: "Bin", file: "commands/bin.md" }, { id: "txt", title: "Txt", file: "commands/a.txt" }],
    keybindings: [{ command: "nope", key: "ctrl+alt+n" }, { command: "bin", key: "x" }],
  } }), { "commands/bin.md": Buffer.from([0xff, 0xfe, 0x00, 0xd8]), "commands/a.txt": "text" });
  t.after(() => cleanup(root));
  assert.deepEqual(pointers(validateManifest(folder)).sort(), ["/contributes/commands/0/file", "/contributes/commands/1/file",
    "/contributes/keybindings/0/command", "/contributes/keybindings/1/key"]);
});

test("file size limits apply to command files and the manifest", (t) => {
  const { root, folder } = fixture(base({ contributes: { commands: [{ id: "big", title: "Big", file: "big.md" }] } }), { "big.md": "x".repeat(70 * 1024) });
  t.after(() => cleanup(root));
  assert.deepEqual(pointers(validateManifest(folder)), ["/contributes/commands/0/file"]);
  fs.writeFileSync(path.join(folder, MANIFEST), JSON.stringify({ ...base(), description: "y".repeat(70 * 1024) }));
  assert.match(errors(validateManifest(folder))[0].message, /larger/);
});

test("invalid JSON and missing manifests are reported, not thrown", (t) => {
  const { root, folder } = fixture("{ not json");
  t.after(() => cleanup(root));
  assert.match(errors(validateManifest(folder))[0].message, /JSON/);
  assert.match(errors(validateManifest(path.join(root, "missing")))[0].message, /missing/);
});

test("semver ranges", () => {
  assert.ok(parseVersion("1.2.3-beta.1"));
  assert.equal(parseVersion("1.2"), undefined);
  for (const [version, range, expected] of [
    ["1.9.0", ">=1.9.0 <2.0.0", true], ["2.0.0", ">=1.9.0 <2.0.0", false], ["1.9.5", "^1.9.0", true], ["2.0.0", "^1.9.0", false],
    ["0.3.4", "^0.3.1", true], ["0.4.0", "^0.3.1", false], ["1.9.9", "~1.9.2", true], ["1.10.0", "~1.9.2", false],
    ["1.4.0", "1.x", true], ["2.0.0", "1.x || 2.x", true], ["3.0.0", "1.x || 2.x", false], ["5.0.0", "*", true], ["1.9.0-beta", ">=1.9.0", true],
  ]) assert.equal(satisfies(version, range), expected, `${version} ${range}`);
  assert.equal(validRange("not a range"), false);
});

test("keys normalise and plain typing keys are refused", () => {
  assert.equal(normalizeKey("Ctrl+Shift+K"), "ctrl+shift+k");
  assert.equal(normalizeKey("alt+F4"), "alt+f4");
  assert.equal(normalizeKey("F8"), "f8");
  assert.equal(normalizeKey("shift+a"), undefined);
  assert.equal(normalizeKey("ctrl+hyper+a"), undefined);
});
