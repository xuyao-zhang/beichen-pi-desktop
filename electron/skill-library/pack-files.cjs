"use strict";

const { randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { directStat, readSource } = require("../ecosystem/source-files.cjs");
const { issue, safeSegment, MAX_PACK_BYTES } = require("./format.cjs");

const PACK_SUFFIX = ".beichen-skills.json";

async function selectedFile(value) {
  if (typeof value !== "string" || value.length > 4096 || !path.isAbsolute(value) ||
      (process.platform === "win32" && !/^[a-z]:[\\/]/i.test(value))) throw issue("pack_path_invalid");
  const location = path.resolve(value);
  const parts = path.relative(path.parse(location).root, location).split(path.sep);
  if (!location.endsWith(PACK_SUFFIX) || parts.some((part) => !safeSegment(part))) throw issue("pack_path_invalid");
  const parent = path.dirname(location);
  const before = await directStat(parent, "directory");
  return { location, parent, async assertParent() {
    const after = await directStat(parent, "directory");
    if (after.dev !== before.dev || after.ino !== before.ino) throw issue("pack_path_changed");
  } };
}

async function readPackFile(file) {
  const selected = await selectedFile(file);
  const result = await readSource(selected.location, MAX_PACK_BYTES);
  await selected.assertParent();
  if (!result) throw issue("pack_unavailable");
  return result.bytes;
}

async function writePackFile(file, bytes, beforePublish) {
  const selected = await selectedFile(file);
  if (!Buffer.isBuffer(bytes) || bytes.length > MAX_PACK_BYTES) throw issue("pack_limit");
  const temporary = path.join(selected.parent, `.beichen-skills-${randomUUID()}.next`);
  const handle = await fs.open(temporary, "wx", 0o600);
  const staged = await handle.stat({ bigint: true });
  try {
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally { await handle.close(); }
    await selected.assertParent();
    const actual = await directStat(temporary, "file");
    if (actual.dev !== staged.dev || actual.ino !== staged.ino || Number(actual.size) !== bytes.length) throw issue("pack_path_changed");
    await selected.assertParent();
    await beforePublish?.();
    try { await fs.link(temporary, selected.location); }
    catch (error) { throw issue(error.code === "EEXIST" ? "pack_already_exists" : "pack_publish_failed"); }
  } finally {
    const actual = await fs.lstat(temporary, { bigint: true }).catch((error) => { if (error.code !== "ENOENT") throw error; });
    if (actual?.isFile() && actual.dev === staged.dev && actual.ino === staged.ino) await fs.unlink(temporary);
  }
}

module.exports = { PACK_SUFFIX, readPackFile, writePackFile };
