import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const TOOL_NAME = "apply_patch";
const MULTI_EDIT_TOOL = "multi_edit";
const MAX_PATCH_BYTES = 1_048_576;
const MAX_DIFF_TEXT = 12_000;
// The diff is stored with the tool result in the session; deleting a large
// file must not grow the session record without bound.
const MAX_DIFF_DETAILS = 1_048_576;
const PATCH_MARKS = { add: "A", update: "M", delete: "D", move: "R" } as const;

type Change = { action: "add" | "update" | "delete" | "move"; path: string; from?: string };
type FileDiff = Change & { additions: number; deletions: number; binary?: boolean };
type PatchHost = {
  available(cwd: string): Promise<boolean>;
  apply(cwd: string, patch: string): Promise<{ changes: Change[]; diff?: string; files?: FileDiff[] }>;
  recover(cwd: string): Promise<{ recovered: boolean }>;
};
type CheckpointSource = { cwd: string; sessionId: string; entryId: string | null; reason: "prompt" | "tool" | "turn_end"; label: string; paths?: string[] };
type CheckpointService = { capture(input: CheckpointSource): Promise<unknown> };
type WorkspaceLease = { withWorkspaceWriteLease<T>(cwd: string, operation: () => Promise<T>): Promise<T> };
type MissionFileClaim = { path: string; kind: "file" | "directory" };
type MultiEditChange = { path: string; replacements: number; revision: string };
type MultiEditHost = {
  applyMultiEdit(input: {
    cwd: string; stateDir: string; input: unknown; signal?: AbortSignal;
    withNativeLease?: WorkspaceLease["withWorkspaceWriteLease"];
    beforeCommit(authority: { cwd: string; paths: string[] }): Promise<void>;
  }): Promise<{ changes: MultiEditChange[] }>;
};

function checkpointSource(ctx: ExtensionContext) {
  const session = ctx.sessionManager;
  const hasMessages = session.getBranch().some((entry) => entry.type === "message" || entry.type === "custom_message" || entry.type === "compaction" || entry.type === "branch_summary");
  return { cwd: ctx.cwd, sessionId: session.getSessionId(), entryId: hasMessages ? session.getLeafId() : null };
}

function snapshotPath(cwd: string, value: unknown) {
  if (typeof value !== "string" || !value) throw new Error("文件修改缺少目标路径");
  const expanded = /^~[/\\]/.test(value) ? path.join(os.homedir(), value.slice(2)) : value;
  return path.relative(cwd, path.resolve(cwd, expanded));
}

function userText(content: unknown) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.find((block) => block?.type === "text" && typeof block.text === "string")?.text ?? "";
  return "";
}

export default function workbenchTools(pi: ExtensionAPI) {
  const stateDir = process.env.BEICHEN_WORKBENCH_WORKSPACE_STATE;
  if (!stateDir || !path.isAbsolute(stateDir)) return;
  const require = createRequire(import.meta.url);
  const { createPatchHost } = require("../../electron/workbench/patch-host.cjs") as { createPatchHost(stateDir: string): PatchHost };
  const { WorkspaceCheckpoints } = require("../../electron/workspace/checkpoints.cjs") as { WorkspaceCheckpoints: new (input: { stateDir: string }) => CheckpointService };
  const { parsePatch } = require("../../electron/workspace/patch-format.cjs") as { parsePatch(input: string): { file: string; destination?: string }[] };
  const { relativePath } = require("../../electron/workspace/workspace-paths.cjs") as { relativePath(input: string): string };
  const { parseMissionWriteScope, assertMissionPatchScope } = require("../../electron/workspace/mission-write-scope.cjs") as {
    parseMissionWriteScope(raw: string | undefined): MissionFileClaim[] | undefined;
    assertMissionPatchScope(root: string, patch: string, claims: MissionFileClaim[]): Promise<void>;
  };
  const missionScope = parseMissionWriteScope(process.env.BEICHEN_MISSION_ROLE ? process.env.BEICHEN_MISSION_WORKFLOW_WRITE_SCOPE : undefined);
  const host = createPatchHost(stateDir);
  const checkpoints = new WorkspaceCheckpoints({ stateDir });
  const sessionDatabase = process.env.BEICHEN_WORKBENCH_SESSION_DATABASE;
  const helperPath = process.env.BEICHEN_WORKBENCH_SANDBOX_HELPER;
  const native = sessionDatabase && helperPath && path.isAbsolute(sessionDatabase) && path.isAbsolute(helperPath)
    ? (require("../../electron/workbench/powershell-host.cjs") as {
      createPowerShellHost(input: { stateDir: string; sessionDatabase: string; helperPath: string }): WorkspaceLease;
    }).createPowerShellHost({ stateDir, sessionDatabase, helperPath }) : undefined;

  pi.registerTool({
    name: TOOL_NAME,
    label: "Apply workspace patch",
    description: "Apply a recoverable transaction to workspace-relative files. Wrap changes in *** Begin Patch and *** End Patch. Use *** Add File: PATH, *** Update File: PATH, *** Delete File: PATH and optional *** Move to: PATH. Start update hunks with @@, prefix context, removed and added lines with space, -, and + respectively. All context and paths must validate before the transaction writes files.",
    promptSnippet: "Apply a recoverable multi-file text patch relative to the current workspace",
    executionMode: "sequential",
    parameters: {
      type: "object",
      properties: { patch: { type: "string", minLength: 1, maxLength: MAX_PATCH_BYTES } },
      required: ["patch"],
      additionalProperties: false,
    },
    async execute(id, { patch }, signal, _onUpdate, ctx) {
      if (ctx.mode !== "rpc" || !pi.getActiveTools().includes(TOOL_NAME) || !await host.available(ctx.cwd)) {
        throw new Error("Transactional patching is unavailable in this workspace.");
      }
      if (typeof patch !== "string" || !patch.trim() || Buffer.byteLength(patch, "utf8") > MAX_PATCH_BYTES) {
        throw new Error("Provide patch text up to 1 MiB in UTF-8.");
      }
      signal?.throwIfAborted();
      // A patch approved on its exact diff applies only to the bytes that diff was computed from.
      const approved = (globalThis as typeof globalThis & { [key: symbol]: Map<string, { path: string; sha: string | null }[]> | undefined })[
        Symbol.for("beichen.approved-preimages")];
      const preimages = approved?.get(id);
      approved?.delete(id);
      const apply = async () => {
        if (preimages) {
          const { preimagesUnchanged } = require("../../electron/workspace/approval-preview.cjs") as {
            preimagesUnchanged(items: { path: string; sha: string | null }[]): Promise<{ changed?: string }>;
          };
          const { changed } = await preimagesUnchanged(preimages);
          if (changed) throw new Error(`The file changed after the patch was approved, so nothing was written: ${changed}. Read it again and propose the patch anew.`);
        }
        if (missionScope) await assertMissionPatchScope(ctx.cwd, patch, missionScope);
        signal?.throwIfAborted();
        return host.apply(ctx.cwd, patch);
      };
      const result = await (native ? native.withWorkspaceWriteLease(ctx.cwd, apply) : apply());
      await refreshReadLedger(ctx.cwd, result.changes.map(({ path: changed }) => changed));
      // One line per net file change with its line counts, followed by the
      // git-compatible diff of the committed transaction (also in details.diff).
      const files = result.files ?? [];
      const summary = files.length
        ? files.map(({ action, path, from, additions, deletions, binary }) =>
          `${PATCH_MARKS[action]} ${from ? `${from} → ` : ""}${path}${binary ? " (binary)" : ` (+${additions} −${deletions})`}`)
        : result.changes.map(({ action, path, from }) => `${action} ${from ? `${from} → ` : ""}${path}`);
      const diff = result.diff ?? "";
      const stored = diff.length > MAX_DIFF_DETAILS;
      const where = stored ? `the tool details keep its first ${MAX_DIFF_DETAILS} characters` : "the complete diff is in the tool details";
      const shown = diff.length > MAX_DIFF_TEXT
        ? `${diff.slice(0, MAX_DIFF_TEXT)}\n[Diff truncated after ${MAX_DIFF_TEXT} characters; ${where}.]`
        : diff;
      return {
        content: [{ type: "text", text: [`Applied workspace patch.`, ...summary, ...(shown ? ["", shown.trimEnd()] : [])].join("\n") }],
        details: stored ? { ...result, diff: diff.slice(0, MAX_DIFF_DETAILS), diffTruncated: true } : result,
      };
    },
  });

  if (!process.env.BEICHEN_MISSION_ROLE) {
    const { applyMultiEdit } = require("../../electron/workspace/multi-edit.cjs") as MultiEditHost;
    pi.registerTool({
      name: MULTI_EDIT_TOOL,
      label: "Apply exact edits",
      description: "Apply ordered literal UTF-8 replacements in existing workspace files as one recoverable transaction. Each replacement defaults to one exact match. Supply the actual line endings in the matched text. A file may include a SHA-256 revision to require the exact source bytes.",
      promptSnippet: "Apply ordered exact text replacements across workspace files",
      executionMode: "sequential",
      parameters: {
        type: "object", required: ["files"], additionalProperties: false,
        properties: { files: {
          type: "array", minItems: 1, maxItems: 32, items: {
            type: "object", required: ["path", "edits"], additionalProperties: false,
            properties: {
              path: { type: "string", minLength: 1, maxLength: 1024 },
              revision: { type: "string", pattern: "^[a-f0-9]{64}$" },
              edits: { type: "array", minItems: 1, maxItems: 64, items: {
                type: "object", required: ["oldText", "newText"], additionalProperties: false,
                properties: { oldText: { type: "string", minLength: 1, maxLength: MAX_PATCH_BYTES },
                  newText: { type: "string", maxLength: MAX_PATCH_BYTES }, matches: { type: "integer", minimum: 1, maximum: 1000 } },
              } },
            },
          },
        } },
      },
      async execute(_id, input, signal, _update, ctx) {
        if (ctx.mode !== "rpc" || !pi.getActiveTools().includes(MULTI_EDIT_TOOL) || !await host.available(ctx.cwd)) {
          throw new Error("Exact edits are unavailable in this workspace.");
        }
        const result = await applyMultiEdit({ cwd: ctx.cwd, stateDir, input, signal, withNativeLease: native?.withWorkspaceWriteLease,
          async beforeCommit({ paths }) {
            await checkpoints.capture({ ...checkpointSource(ctx), reason: "tool", label: `${MULTI_EDIT_TOOL} ${paths[0]}`, paths })
              .catch((error) => warnCheckpoint(ctx, error));
          },
        });
        await refreshReadLedger(ctx.cwd, result.changes.map(({ path: changed }) => changed));
        const text = result.changes.length
          ? result.changes.map(({ path, replacements }) => `${path} · ${replacements} replacements`).join("\n")
          : "The ordered edits produced identical file contents.";
        return { content: [{ type: "text", text }], details: result };
      },
    });
  }

  // The permission extension's read ledger (workbench-permissions.ts) follows this process's own patches,
  // so a later edit is not reported as stale and a later overwrite does not ask for a fresh read.
  async function refreshReadLedger(cwd: string, files: string[]) {
    const ledger = (globalThis as typeof globalThis & { [key: symbol]: Map<string, { sha: string; complete: boolean }> | undefined })[
      Symbol.for("beichen.read-ledger")];
    if (!ledger) return;
    for (const file of files) {
      const absolute = path.resolve(cwd, file);
      const key = process.platform === "win32" ? absolute.toLowerCase() : absolute;
      const seen = ledger.get(key);
      if (!seen) continue;
      const bytes = await readFile(absolute).catch(() => undefined);
      if (bytes) ledger.set(key, { sha: createHash("sha256").update(bytes).digest("hex"), complete: seen.complete });
      else ledger.delete(key);
    }
  }

  function warnCheckpoint(ctx: ExtensionContext, error: unknown) {
    // Checkpoint errors read "中文 · English"; each half of the notice gets the reason in its own language.
    const reason = (error instanceof Error ? error.message : String(error)).slice(0, 240);
    const [zh, en = zh] = reason.split(" · ");
    ctx.ui.notify(`未能保存文件检查点，此次修改无法从检查点撤销：${zh} · Could not save a file checkpoint, so this change cannot be undone from checkpoints: ${en}`, "warning");
  }

  pi.on("session_start", async (_event, ctx) => {
    const names = pi.getActiveTools();
    if (!names.includes(TOOL_NAME) && !names.includes(MULTI_EDIT_TOOL)) return;
    if (ctx.mode !== "rpc" || !await host.available(ctx.cwd)) {
      pi.setActiveTools(names.filter((name) => name !== TOOL_NAME && name !== MULTI_EDIT_TOOL));
      return;
    }
    try {
      const { recovered } = await host.recover(ctx.cwd);
      if (recovered) ctx.ui.notify("已恢复工作区中的未完成补丁事务。", "info");
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      if (!reason.startsWith("Another process is applying or recovering")) ctx.ui.notify(`工作区补丁恢复需要处理：${reason}`, "warning");
    }
  });

  // Pi emits this before adding the user message to its transcript, including
  // queued instructions that are delivered after the current tool batch.
  pi.on("message_start", async (event, ctx) => {
    if (ctx.mode !== "rpc" || event.message.role !== "user") return;
    try {
      await checkpoints.capture({ ...checkpointSource(ctx), reason: "prompt", label: userText(event.message.content).slice(0, 320) });
    } catch (error) {
      ctx.ui.notify(`未能保存提问前的文件检查点：${error instanceof Error ? error.message : String(error)}`, "warning");
    }
  });

  // Seal the turn once Pi will not continue on its own: the "this turn"
  // review compares this image with the prompt checkpoint above.
  pi.on("agent_settled", async (_event, ctx) => {
    if (ctx.mode !== "rpc") return;
    try {
      await checkpoints.capture({ ...checkpointSource(ctx), reason: "turn_end", label: "" });
    } catch (error) {
      ctx.ui.notify(`未能保存本轮结束时的文件检查点：${error instanceof Error ? error.message : String(error)}`, "warning");
    }
  });

  pi.on("tool_call", async (event, ctx) => {
    if (ctx.mode !== "rpc" || !["write", "edit", TOOL_NAME].includes(event.toolName)) return;
    let paths: string[];
    try {
      // The target must be a valid path inside the workspace; anything else is refused here.
      const args = event.input as Record<string, unknown>;
      if (event.toolName === TOOL_NAME) {
        if (typeof args.patch !== "string" || Buffer.byteLength(args.patch, "utf8") > MAX_PATCH_BYTES) throw new Error("补丁文本无效");
        paths = parsePatch(args.patch).flatMap(({ file, destination }) => destination ? [file, destination] : [file]);
      } else {
        paths = [snapshotPath(ctx.cwd, args.path ?? args.file_path)];
      }
      for (const target of paths) relativePath(target);
    } catch (error) {
      return { block: true, reason: `文件修改的目标路径无效：${error instanceof Error ? error.message : String(error)} · The edit target is not a valid workspace path.` };
    }
    try {
      await checkpoints.capture({ ...checkpointSource(ctx), reason: "tool", label: `${event.toolName} ${paths[0] ?? ""}`, paths });
    } catch (error) {
      // A checkpoint is a convenience for undo, never a gate: the edit proceeds and the user is told it has no restore point.
      warnCheckpoint(ctx, error);
    }
  });
}
