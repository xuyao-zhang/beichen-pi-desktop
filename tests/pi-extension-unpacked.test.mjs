import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// The packaged Pi child runs on the bundled Node runtime, which cannot read app.asar. Every main-process module a Pi
// extension loads, and every module those load in turn, must therefore be listed in build.asarUnpack.
const root = fileURLToPath(new URL("..", import.meta.url));
const manifest = JSON.parse(await fs.readFile(path.join(root, "package.json"), "utf8"));
const unpacked = manifest.build.asarUnpack;
const covered = (relative) => unpacked.some((entry) => entry.endsWith("/**")
  ? relative.startsWith(entry.slice(0, -2)) : entry === relative);

async function requiresOf(file) {
  const source = await fs.readFile(file, "utf8");
  return [...source.matchAll(/require\("(\.{1,2}\/[^"]+\.cjs)"\)/g)].map((match) => path.resolve(path.dirname(file), match[1]));
}

test("every main-process module the Pi extensions load is unpacked from the app archive", async () => {
  const extensions = (await fs.readdir(path.join(root, "resources", "pi-extensions"))).filter((name) => name.endsWith(".ts"))
    .map((name) => path.join(root, "resources", "pi-extensions", name));
  const seen = new Set();
  const queue = [];
  for (const extension of extensions) {
    for (const target of await requiresOf(extension)) if (target.startsWith(path.join(root, "electron"))) queue.push(target);
  }
  const missing = [];
  while (queue.length) {
    const file = queue.shift();
    const relative = path.relative(root, file).split(path.sep).join("/");
    if (seen.has(relative)) continue;
    seen.add(relative);
    if (!covered(relative)) missing.push(relative);
    for (const target of await requiresOf(file)) queue.push(target);
  }
  assert.ok(seen.has("electron/workbench/permission-mode-channel.cjs"));
  assert.ok(seen.has("electron/workbench/permission-rules.cjs"));
  assert.deepEqual(missing, []);
});
