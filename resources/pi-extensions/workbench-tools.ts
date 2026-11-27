import { createRequire } from "node:module";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const TOOL_NAME = "apply_patch";
const MAX_PATCH_BYTES = 1_048_576;

type Change = { action: "add" | "update" | "delete" | "move"; path: string; from?: string };
type PatchHost = {
  available(cwd: string): Promise<boolean>;
  apply(cwd: string, patch: string): Promise<{ changes: Change[] }>;
  recover(cwd: string): Promise<{ recovered: boolean }>;
};

export default function workbenchTools(pi: ExtensionAPI) {
  const stateDir = process.env.BEICHEN_WORKBENCH_WORKSPACE_STATE;
  if (!stateDir || !path.isAbsolute(stateDir)) return;
  const require = createRequire(import.meta.url);
  const { createPatchHost } = require("../../electron/workbench/patch-host.cjs") as { createPatchHost(stateDir: string): PatchHost };
  const host = createPatchHost(stateDir);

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
    async execute(_id, { patch }, signal, _onUpdate, ctx) {
      if (ctx.mode !== "rpc" || !pi.getActiveTools().includes(TOOL_NAME) || !await host.available(ctx.cwd)) {
        throw new Error("Transactional patching is unavailable in this workspace.");
      }
      if (typeof patch !== "string" || !patch.trim() || Buffer.byteLength(patch, "utf8") > MAX_PATCH_BYTES) {
        throw new Error("Provide patch text up to 1 MiB in UTF-8.");
      }
      signal?.throwIfAborted();
      const result = await host.apply(ctx.cwd, patch);
      const changes = result.changes.map(({ action, path, from }) => `${action} ${from ? `${from} → ` : ""}${path}`);
      return {
        content: [{ type: "text", text: `Applied workspace patch.\n${changes.join("\n")}` }],
        details: result,
      };
    },
  });

  pi.on("session_start", async (_event, ctx) => {
    const names = pi.getActiveTools();
    if (!names.includes(TOOL_NAME)) return;
    if (ctx.mode !== "rpc" || !await host.available(ctx.cwd)) {
      pi.setActiveTools(names.filter((name) => name !== TOOL_NAME));
      return;
    }
    try {
      const { recovered } = await host.recover(ctx.cwd);
      if (recovered) ctx.ui.notify("已恢复工作区中的未完成补丁事务。", "info");
    } catch (error) {
      ctx.ui.notify(`工作区补丁恢复需要处理：${error instanceof Error ? error.message : String(error)}`, "warning");
    }
  });
}
