import { realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const PROTECTED = new Set([".git", ".codex", ".claude", ".gemini", ".pi"]);

function scopeAllows(root: string, target: string) {
  const relative = path.relative(root, target);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
    && !relative.split(path.sep).some((segment) => PROTECTED.has(segment.toLowerCase()));
}

export default function missionScope(pi: ExtensionAPI) {
  const role = process.env.BEICHEN_MISSION_ROLE;
  if (role !== "planner" && role !== "executor" && role !== "reviewer") return;
  const allowedNames = new Set(["read", "grep", "find", "ls"]);
  if (role === "executor") allowedNames.add("apply_patch");
  const artifacts = process.env.BEICHEN_ARTIFACT_ACCESS === "publish";
  if (artifacts) {
    allowedNames.add("read_artifact");
    allowedNames.add("publish_artifact");
  }

  pi.on("session_start", async (_event, ctx) => {
    if (ctx.mode !== "rpc") return;
    const active = pi.getActiveTools();
    if (active.length !== allowedNames.size || !active.every((name) => allowedNames.has(name))) return;
    pi.registerCommand("beichen-mission-scope", {
      description: "Inspect this worker's verified role and tool scope",
      handler: async (_args, commandContext) => {
        commandContext.ui.notify(`Mission role: ${role}. Tools: ${active.join(", ")}.`, "info");
      },
    });
  });

  pi.on("tool_call", async (event, ctx) => {
    if (!allowedNames.has(event.toolName)) return { block: true, reason: "This tool is unavailable in the Mission role." };
    if (event.toolName === "apply_patch" || (artifacts && (event.toolName === "read_artifact" || event.toolName === "publish_artifact"))) return;
    const args = event.input as Record<string, unknown>;
    const requested = args.path ?? args.file_path ?? ".";
    if (typeof requested !== "string" || !requested || requested.includes("\0")) return { block: true, reason: "Use a path inside this managed checkout." };
    const expanded = /^~[/\\]/.test(requested) ? path.join(os.homedir(), requested.slice(2)) : requested;
    const root = await realpath(ctx.cwd);
    const lexical = path.resolve(root, expanded);
    if (!scopeAllows(root, lexical)) return { block: true, reason: "The path is outside this worker's checkout scope." };
    const resolved = await realpath(lexical);
    if (!scopeAllows(root, resolved)) return { block: true, reason: "The resolved path is outside this worker's checkout scope." };
  });
}
