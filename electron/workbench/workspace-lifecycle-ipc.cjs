"use strict";

const path = require("node:path");
const { workspaceToolsEnabled } = require("./workspace-bridge.cjs");
const { isPathInside, pathsEqual } = require("../runtime-utils.cjs");
const { realDirectory } = require("../workspace/workspace-paths.cjs");
const { snapshotSelection } = require("../workspace/worktree-snapshot.cjs");

const UUID = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/;
const PREFIX = "workbench:lifecycle-";
const READS = new Set(["snapshot-preview", "preview-list", "preview-status", "merge-list", "merge-status"]);

function request(input, fields) {
  if (input === undefined) return {};
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some((key) => !fields.includes(key))) {
    throw new Error("Invalid Worktree lifecycle request");
  }
  return input;
}

function id(input) {
  if (typeof input !== "string" || !UUID.test(input)) throw new Error("Invalid Worktree lifecycle ID");
  return input;
}

function validOwner(record) {
  return record && !record.closed && !record.window?.isDestroyed?.() && workspaceToolsEnabled(record.config ?? {});
}

async function project(record, getService) {
  if (!validOwner(record)) throw new Error("Worktree lifecycle requires the full Code workbench");
  const selected = record.config.cwd;
  if (typeof selected !== "string" || !path.isAbsolute(selected)) throw new Error("The current project is unavailable");
  const projectCwd = await realDirectory(selected);
  const service = getService(record);
  const assertCurrent = async () => {
    if (!validOwner(record) || !pathsEqual(selected, record.config.cwd) || !pathsEqual(await realDirectory(selected), projectCwd)) {
      throw new Error("The selected project changed during the Worktree operation");
    }
  };
  await assertCurrent();
  return { record, projectCwd, service, assertCurrent };
}

async function projectWorktree(context, value) {
  const target = id(value);
  const scope = await context.service.list({ cwd: context.projectCwd });
  const worktree = scope.find((entry) => entry.workspaceId === target && entry.phase === "active");
  if (!worktree) throw new Error("The Worktree does not belong to the selected project");
  return worktree;
}

async function projectReceipt(context, type, value) {
  const key = type + "Id";
  const lookup = type === "preview" ? "lookupLocalPreview" : "lookupMerge";
  const receiptId = id(value);
  try {
    const receipt = await context.service[lookup]({ [key]: receiptId });
    const worktree = await projectWorktree(context, receipt.workspaceId);
    return { receipt, worktree };
  } catch {
    throw new Error("The Worktree receipt does not belong to the selected project");
  }
}

function authority(context, action, worktree, resource = {}) {
  return {
    action, projectCwd: context.projectCwd,
    ...(worktree ? { workspaceId: worktree.workspaceId, worktreeCwd: worktree.cwd, originalCwd: worktree.repository } : {}),
    ...resource,
  };
}

function registerWorkspaceLifecycleIpc({ ipcMain, recordForEvent, getService, withMutation, createManagedSession }) {
  if (typeof withMutation !== "function") throw new Error("Worktree lifecycle needs an active session and lease controller");
  const pending = new Set();

  const operate = (context, action, worktree, resource, run) =>
    withMutation(context.record, authority(context, action, worktree, resource), async () => {
      await context.assertCurrent();
      return run();
    });

  const routes = {
    async "snapshot-preview"(ctx, input) {
      const { workspaceId, previewId } = request(input, ["workspaceId", "previewId"]);
      if (workspaceId && previewId) throw new Error("Choose one snapshot source");
      const source = workspaceId === undefined && previewId === undefined ? ctx.projectCwd :
        workspaceId !== undefined ? (await projectWorktree(ctx, workspaceId)).repository :
          (await projectReceipt(ctx, "preview", previewId)).worktree.repository;
      return ctx.service.inspectSnapshot({ cwd: source });
    },

    async create(ctx, input) {
      const { title, snapshot } = request(input, ["title", "snapshot"]);
      snapshotSelection(snapshot);
      if (title !== undefined && (typeof title !== "string" || !title.trim() || title.length > 120)) throw new Error("Invalid Worktree title");
      const options = { ...(title === undefined ? {} : { title }), ...(snapshot === undefined ? {} : { snapshot }) };
      return operate(ctx, "create", null, {}, async () => {
        if (createManagedSession) return createManagedSession(ctx.record, options);
        const created = await ctx.service.create({ ...options, cwd: ctx.projectCwd });
        const childCwd = await realDirectory(path.join(created.cwd, path.relative(created.repository, ctx.projectCwd)));
        if (!pathsEqual(childCwd, created.cwd) && !isPathInside(created.cwd, childCwd)) throw new Error("The new project folder is outside its Worktree");
        return { worktree: created, selectedCwd: childCwd };
      });
    },

    async "preview-list"(ctx, input) {
      const { workspaceId } = request(input, ["workspaceId"]);
      if (workspaceId !== undefined) return ctx.service.listLocalPreviews({ workspaceId: (await projectWorktree(ctx, workspaceId)).workspaceId });
      const worktrees = (await ctx.service.list({ cwd: ctx.projectCwd })).filter((entry) => entry.phase === "active");
      return ctx.service.listLocalPreviews({ workspaceIds: worktrees.map((entry) => entry.workspaceId) });
    },

    async "preview-status"(ctx, input) {
      const { previewId } = request(input, ["previewId"]);
      await projectReceipt(ctx, "preview", previewId);
      return ctx.service.localPreviewStatus({ previewId });
    },

    async "preview-begin"(ctx, input) {
      const { workspaceId, snapshot } = request(input, ["workspaceId", "snapshot"]);
      snapshotSelection(snapshot);
      const worktree = await projectWorktree(ctx, workspaceId);
      return operate(ctx, "preview-begin", worktree, {}, () => ctx.service.beginLocalPreview({ workspaceId, snapshot }));
    },

    async "preview-return"(ctx, input) {
      const { previewId, savePreviewEdits } = request(input, ["previewId", "savePreviewEdits"]);
      snapshotSelection(savePreviewEdits);
      const { worktree } = await projectReceipt(ctx, "preview", previewId);
      return operate(ctx, "preview-return", worktree, { previewId }, () => ctx.service.returnLocalPreview({ previewId, savePreviewEdits }));
    },

    async "merge-list"(ctx, input) {
      const { workspaceId } = request(input, ["workspaceId"]);
      if (workspaceId !== undefined) return ctx.service.listMerges({ workspaceId: (await projectWorktree(ctx, workspaceId)).workspaceId });
      const worktrees = new Set((await ctx.service.list({ cwd: ctx.projectCwd })).map((entry) => entry.workspaceId));
      return (await ctx.service.listMerges()).filter((receipt) => worktrees.has(receipt.workspaceId));
    },

    async "merge-status"(ctx, input) {
      const { mergeId } = request(input, ["mergeId"]);
      await projectReceipt(ctx, "merge", mergeId);
      return ctx.service.mergeStatus({ mergeId });
    },

    async "merge-prepare"(ctx, input) {
      const { workspaceId, strategy, message } = request(input, ["workspaceId", "strategy", "message"]);
      const worktree = await projectWorktree(ctx, workspaceId);
      return operate(ctx, "merge-prepare", worktree, {}, () => ctx.service.prepareMerge({ workspaceId, strategy, message }));
    },

    async collect(ctx, input) {
      const { workspaceId } = request(input, ["workspaceId"]);
      const worktree = await projectWorktree(ctx, workspaceId);
      return operate(ctx, "collect", worktree, {}, () => ctx.service.collectMerged({ workspaceId }));
    },
  };

  const mergeMutations = { resolve: "resolveMerge", continue: "continueMerge", apply: "applyMerge", close: "closeMerge" };
  for (const [action, method] of Object.entries(mergeMutations)) {
    const name = "merge-" + action;
    routes[name] = async (ctx, input) => {
      const payload = request(input, action === "resolve" ? ["mergeId", "path", "choice"] : ["mergeId"]);
      const { receipt, worktree } = await projectReceipt(ctx, "merge", payload.mergeId);
      return operate(ctx, name, worktree, { mergeId: receipt.mergeId, integrationCwd: receipt.cwd },
        () => ctx.service[method](payload));
    };
  }

  for (const [name, handler] of Object.entries(routes)) {
    ipcMain.handle(PREFIX + name, async (event, input) => {
      const record = recordForEvent(event);
      const running = project(record, getService).then(async (context) => {
        const result = await handler(context, input);
        // A mutation may intentionally change the selected window. Reads must
        // still refer to the same project when they return.
        if (READS.has(name)) await context.assertCurrent();
        return result;
      });
      pending.add(running);
      try {
        return await running;
      } finally {
        pending.delete(running);
      }
    });
  }

  return async () => {
    for (const name of Object.keys(routes)) ipcMain.removeHandler(PREFIX + name);
    await Promise.allSettled(pending);
  };
}

module.exports = { registerWorkspaceLifecycleIpc };
