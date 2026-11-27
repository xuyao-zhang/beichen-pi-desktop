"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { pathKey } = require("../workspace/workspace-paths.cjs");

function lstat(location) {
  try { return fs.lstatSync(location); } catch (error) { if (error.code !== "ENOENT") throw error; }
}

function withRulesDatabase(stateDir, filename, write, operation) {
  if (typeof stateDir !== "string" || !path.isAbsolute(stateDir) || !/^[a-z][a-z-]*\.sqlite$/.test(filename) ||
    /(?:^|[\\/])\.(?:codex|claude|gemini|pi|agents|git)(?:[\\/]|$)/i.test(stateDir)) {
    throw new Error("An app-owned rule storage directory is required");
  }
  const target = path.resolve(stateDir);
  const volume = path.parse(target).root;
  let current = volume;
  for (const component of path.relative(volume, target).split(path.sep)) {
    current = path.join(current, component);
    let info = lstat(current);
    if (!info && !write) return undefined;
    if (!info) {
      try { fs.mkdirSync(current, { mode: 0o700 }); } catch (error) { if (error.code !== "EEXIST") throw error; }
      info = lstat(current);
    }
    if (!info?.isDirectory() || info.isSymbolicLink() || pathKey(fs.realpathSync(current)) !== pathKey(current)) {
      throw new Error("Rule storage is not a physical application directory");
    }
  }
  const file = path.join(target, filename);
  for (const suffix of ["", "-journal", "-wal", "-shm"]) {
    const candidate = file + suffix;
    const info = lstat(candidate);
    if (!info && !suffix && !write) return undefined;
    if (info && (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || pathKey(fs.realpathSync(candidate)) !== pathKey(candidate))) {
      throw new Error("Rule storage contains an unsafe database path");
    }
  }
  const db = new DatabaseSync(file, { readOnly: !write, timeout: 2_000 });
  try { return operation(db); } finally { db.close(); }
}

module.exports = { withRulesDatabase };
