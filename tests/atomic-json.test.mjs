import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import atomic from "../electron/config/atomic-json.cjs";

const { writeJsonAtomic, readState, updateState } = atomic;
const moduleFile = fileURLToPath(new URL("../electron/config/atomic-json.cjs", import.meta.url));

function scratch(t) {
  const parent = fs.realpathSync.native(os.tmpdir());
  const root = fs.mkdtempSync(path.join(parent, "beichen-atomic-json-"));
  t.after(() => {
    const resolved = fs.realpathSync.native(root);
    assert.equal(path.dirname(resolved), parent);
    fs.rmSync(resolved, { recursive: true, force: true });
  });
  return root;
}

test("atomic JSON writes replace the whole file, keep the last good copy and leave no staging files", (t) => {
  const root = scratch(t);
  const file = path.join(root, "nested", "beichen-settings.json");
  assert.deepEqual(readState(file), { status: "missing", value: {} });
  writeJsonAtomic(file, { defaults: { modelId: "a" }, customApis: [{ providerId: "custom-x" }] });
  writeJsonAtomic(file, { defaults: { modelId: "b" }, customApis: [{ providerId: "custom-x" }] });
  assert.deepEqual(readState(file), { status: "ok", value: { defaults: { modelId: "b" }, customApis: [{ providerId: "custom-x" }] } });
  assert.deepEqual(JSON.parse(fs.readFileSync(file + ".bak", "utf8")).defaults, { modelId: "a" });
  assert.deepEqual(fs.readdirSync(path.dirname(file)).sort(), ["beichen-settings.json", "beichen-settings.json.bak"]);
  assert.throws(() => updateState(file, () => ["not", "an", "object"]), /state_root_not_object/);
  assert.equal(readState(file).value.defaults.modelId, "b", "a rejected update changes nothing");
});

test("a torn settings file is moved aside and the last good copy restored before the next write", (t) => {
  const root = scratch(t);
  const file = path.join(root, "beichen-settings.json");
  writeJsonAtomic(file, { customApis: [{ providerId: "custom-keep", encryptedApiKey: "sealed" }], defaults: { modelId: "one" } });
  writeJsonAtomic(file, { customApis: [{ providerId: "custom-keep", encryptedApiKey: "sealed" }], defaults: { modelId: "two" } });
  // A crash in an older, non-atomic writer leaves a truncated file behind.
  const torn = fs.readFileSync(file, "utf8").slice(0, 40);
  fs.writeFileSync(file, torn);
  let now = Date.UTC(2026, 10, 28, 9, 30, 0);
  const { value, read } = updateState(file, (current) => ({ ...current, defaults: { ...current.defaults, thinkingLevel: "low" } }),
    { clock: () => now });
  assert.equal(read.status, "corrupt");
  assert.equal(read.recovered, "backup");
  assert.equal(read.reason, "invalid_json");
  assert.deepEqual(value.customApis, [{ providerId: "custom-keep", encryptedApiKey: "sealed" }], "customApis and keys survive");
  assert.deepEqual(value.defaults, { modelId: "one", thinkingLevel: "low" });
  assert.equal(fs.readFileSync(read.preserved, "utf8"), torn, "the unreadable bytes are preserved for the user");
  assert.match(path.basename(read.preserved), /^beichen-settings\.json\.corrupt-2026-11-28T09-30-00-000Z$/);
  assert.deepEqual(readState(file).value, value);

  // Without any good copy the app starts from defaults but still keeps the unreadable file.
  fs.rmSync(file + ".bak");
  fs.writeFileSync(file, "{\"customApis\": [");
  now += 1000;
  const fresh = readState(file, { clock: () => now });
  assert.equal(fresh.recovered, "defaults");
  assert.deepEqual(fresh.value, {});
  assert.equal(fs.readFileSync(fresh.preserved, "utf8"), "{\"customApis\": [");
  // Only the newest three unreadable copies are kept.
  for (let index = 0; index < 4; index++) {
    fs.writeFileSync(file, "[]");
    now += 1000;
    readState(file, { clock: () => now });
  }
  assert.equal(fs.readdirSync(root).filter((name) => name.includes(".corrupt-")).length, 3);
});

test("a writer killed mid-write never leaves a torn target", (t) => {
  const root = scratch(t);
  const file = path.join(root, "state.json");
  writeJsonAtomic(file, { generation: 0, payload: "x".repeat(1024) });
  // Each child writes a large document and is killed by an exception thrown right after
  // the staging file is written but before the rename.
  for (let generation = 1; generation <= 5; generation++) {
    const script = `
      const fs = require("node:fs");
      const rename = fs.renameSync;
      fs.renameSync = () => { process.exit(9); };
      require(${JSON.stringify(moduleFile)}).writeJsonAtomic(${JSON.stringify(file)}, { generation: ${generation}, payload: "y".repeat(4 * 1024 * 1024) });
    `;
    const child = spawnSync(process.execPath, ["-e", script], { encoding: "utf8" });
    assert.equal(child.status, 9);
    const read = readState(file, { recover: false });
    assert.equal(read.status, "ok");
    assert.equal(read.value.generation, 0, "the previous complete document is still in place");
  }
  writeJsonAtomic(file, { generation: 6 });
  assert.equal(readState(file).value.generation, 6);
  assert.deepEqual(fs.readdirSync(root).sort(), ["state.json", "state.json.bak"], "abandoned staging files are removed");
});
