"use strict";

const { execFile } = require("node:child_process");
const path = require("node:path");
const { promisify } = require("node:util");
const { createWorktreeService } = require("../workspace/worktree-service.cjs");
const { isInside, pathKey, realDirectory } = require("../workspace/workspace-paths.cjs");
const { createPatchHost, projectedRealPath } = require("./patch-host.cjs");
const { validSessionId } = require("./sessions.cjs");

const run = promisify(execFile);
const OBJECT_ID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const GIT_CONTEXT = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_CONFIG_COUNT", "GIT_CONFIG_PARAMETERS", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES"];

function workspaceToolsEnabled(config) {
  return config.surface === "codex" && config.routeTier === "full";
}

async function canForkWorktree(cwd, stateDir) {
  try {
    const directory = await realDirectory(cwd);
    const env = { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" };
    for (const key of GIT_CONTEXT) delete env[key];
    const { stdout } = await run("git", ["-C", directory, "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir", "HEAD^{commit}"], {
      env, encoding: "utf8", windowsHide: true, timeout: 5_000, maxBuffer: 64 * 1024,
    });
    const [root, common, head] = stdout.trimEnd().split(/\r?\n/);
    if (!root || !common || !OBJECT_ID.test(head)) return false;
    const [storage, repository, gitDir] = await Promise.all([projectedRealPath(stateDir), realDirectory(root), realDirectory(common)]);
    return [repository, gitDir].every((parent) => pathKey(parent) !== pathKey(storage) && !isInside(parent, storage));
  } catch {
    return false;
  }
}

function createWorkspaceBridge(stateDir) {
  const service = createWorktreeService({ stateDir });
  const patches = createPatchHost(stateDir);
  const unpublished = new Set();
  const list = async (scope) => (await service.list(scope)).filter((row) => !unpublished.has(row.workspaceId));

  return {
    lifecycle: { ...service, list },
    async capabilities(config) {
      if (!workspaceToolsEnabled(config)) return { worktreeFork: false, applyPatch: false };
      const [worktreeFork, applyPatch] = await Promise.all([canForkWorktree(config.cwd, stateDir), patches.available(config.cwd)]);
      return { worktreeFork, applyPatch };
    },

    async create(input) {
      const source = await realDirectory(input.cwd);
      const created = await service.create({ ...input, cwd: source });
      unpublished.add(created.workspaceId);
      try {
        const repository = created.repository;
        if (pathKey(repository) !== pathKey(source) && !isInside(repository, source)) throw new Error("源项目目录已变更");
        const destination = await realDirectory(path.join(created.cwd, path.relative(repository, source)));
        if (pathKey(destination) !== pathKey(created.cwd) && !isInside(created.cwd, destination)) {
          throw new Error("目标项目目录超出新工作树");
        }
        return { ...created, cwd: destination };
      } catch (error) {
        await service.remove({ workspaceId: created.workspaceId }).catch((cleanup) => { error.cleanupError = cleanup; });
        unpublished.delete(created.workspaceId);
        throw new Error(`工作树无法保留源项目目录：${error.message}`, { cause: error });
      }
    },

    release(workspaceId) {
      unpublished.delete(workspaceId);
    },

    async restoreArchive(input) {
      const restored = await service.restoreWorktreeArchive(input);
      unpublished.add(restored.worktree.workspaceId);
      return restored;
    },

    abandon: ({ workspaceId }) => service.remove({ workspaceId }),

    list,

    status({ workspaceId }) {
      if (unpublished.has(workspaceId)) throw new Error("工作树仍在绑定会话");
      return service.status({ workspaceId });
    },

    remove({ workspaceId }) {
      if (unpublished.has(workspaceId)) throw new Error("工作树仍在绑定会话");
      return service.remove({ workspaceId });
    },
  };
}

function parseForkArgs(argv) {
  const values = {};
  const optionKeys = new Map([["--fork-session", "sessionId"], ["--fork-entry", "entryId"], ["--fork-with-worktree", "useWorktree"]]);
  for (let i = 0; i < argv.length; i++) {
    const [option, inline] = argv[i].split(/=(.*)/s, 2);
    const key = optionKeys.get(option);
    if (!key) continue;
    if (Object.hasOwn(values, key)) throw new Error(`${option} 只能提供一次`);
    if (key === "useWorktree") {
      if (inline !== undefined) throw new Error(`${option} 无需参数`);
      values[key] = true;
      continue;
    }
    const value = inline === undefined ? argv[i + 1] : inline;
    if (!value || value.startsWith("--")) throw new Error(`${option} 缺少参数`);
    if (inline === undefined) i++;
    values[key] = value;
  }
  if (Object.keys(values).length === 0) return undefined;
  if (!validSessionId(values.sessionId) || !/^[a-z\d._-]{1,160}$/i.test(values.entryId ?? "")) {
    throw new Error("用法：--fork-session <会话 ID> --fork-entry <节点 ID> [--fork-with-worktree]");
  }
  return { sessionId: values.sessionId, entryId: values.entryId, useWorktree: Boolean(values.useWorktree) };
}

module.exports = { createWorkspaceBridge, parseForkArgs, workspaceToolsEnabled };
