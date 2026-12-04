"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { applyPatch, previewPatch, recoverPatchTransactions } = require("../workspace/apply-patch.cjs");
const { isInside, pathKey, realDirectory } = require("../workspace/workspace-paths.cjs");

async function projectedRealPath(destination) {
  const missing = [];
  let current = path.resolve(destination);
  for (;;) {
    try {
      const existing = await fs.realpath(current);
      if (!(await fs.stat(existing)).isDirectory()) throw new Error("Workspace state location has no directory ancestor");
      return path.join(existing, ...missing.reverse());
    } catch (error) {
      if (error.code !== "ENOENT" || path.dirname(current) === current) throw error;
      missing.push(path.basename(current));
      current = path.dirname(current);
    }
  }
}

function createPatchHost(stateDir) {
  if (typeof stateDir !== "string" || !path.isAbsolute(stateDir)) throw new Error("An absolute app-owned workspace state directory is required");

  async function available(cwd) {
    try {
      const [workspace, storage] = await Promise.all([realDirectory(cwd), projectedRealPath(stateDir)]);
      return pathKey(workspace) !== pathKey(storage) && !isInside(workspace, storage);
    } catch {
      return false;
    }
  }

  return {
    available,
    preview: (cwd, patch) => previewPatch({ cwd, patch }),
    apply: (cwd, patch) => applyPatch({ cwd, patch, stateDir }),
    recover: (cwd) => recoverPatchTransactions({ cwd, stateDir }),
  };
}

module.exports = { createPatchHost, projectedRealPath };
