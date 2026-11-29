import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const repository = path.resolve(import.meta.dirname, "..");

// Every file the packaged main process reads from resources/ must be shipped by electron-builder
// and produced by the prepare scripts that run before packaging.
test("each packaged native helper the app resolves is built before packaging and shipped as an extra resource", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(repository, "package.json"), "utf8"));
  const shipped = new Map(pkg.build.extraResources.map((entry) => [entry.to, entry.from]));
  const sources = ["electron"].flatMap(function walk(dir) {
    return fs.readdirSync(path.join(repository, dir), { withFileTypes: true }).flatMap((entry) => {
      const relative = path.join(dir, entry.name);
      if (entry.isDirectory()) return walk(relative);
      return entry.name.endsWith(".cjs") ? [relative] : [];
    });
  });
  const helpers = new Set();
  for (const file of sources) {
    const text = fs.readFileSync(path.join(repository, file), "utf8");
    for (const match of text.matchAll(/process\.resourcesPath,\s*"native",\s*"([^"]+)"/g)) helpers.add(match[1]);
  }
  assert.ok(helpers.has("beichen-windows-sandbox.exe") && helpers.has("beichen-approved-file.exe"), [...helpers].join(", "));
  const prepare = `${pkg.scripts["prepare:sandbox"]}`;
  for (const helper of helpers) {
    assert.equal(shipped.get(`native/${helper}`), `output/native/${helper}`, `${helper} is not in build.extraResources`);
    const builder = helper === "beichen-windows-sandbox.exe" ? "tools/build-windows-sandbox.ps1" : "electron/escalations/build-replace-helper.ps1";
    assert.ok(prepare.includes(builder), `prepare:sandbox does not build ${helper}`);
  }
  for (const script of ["predist", "dist:dir"]) assert.match(pkg.scripts[script], /npm run prepare:sandbox/, script);
});

// r4-plugins: built-in plugins ship read-only beside the app, where the main process looks for them.
test("built-in plugins are shipped as an extra resource at the path the plugin host reads", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(repository, "package.json"), "utf8"));
  const entry = pkg.build.extraResources.find((item) => item.to === "plugins");
  assert.equal(entry?.from, "resources/plugins");
  const main = fs.readFileSync(path.join(repository, "electron", "main.cjs"), "utf8");
  assert.match(main, /path\.join\(process\.resourcesPath, "plugins"\)/);
  assert.match(main, /path\.join\(ROOT_DIR, "resources", "plugins"\)/);
  for (const id of ["beichen-themes-classic", "beichen-git-helpers", "beichen-writing"]) {
    assert.ok(fs.existsSync(path.join(repository, "resources", "plugins", id, "beichen-plugin.json")), id);
  }
});
