import { realpath } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const PROTECTED = new Set([".git", ".codex", ".claude", ".gemini", ".pi"]);
const DECISION_TOOL = "request_decision";

function scopeAllows(root: string, target: string) {
  const relative = path.relative(root, target);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
    && !relative.split(path.sep).some((segment) => PROTECTED.has(segment.toLowerCase()));
}

export default function missionScope(pi: ExtensionAPI) {
  const role = process.env.BEICHEN_MISSION_ROLE;
  if (role !== "planner" && role !== "executor" && role !== "reviewer") return;
  type Claim = { path: string; kind: "file" | "directory" };
  const require = createRequire(import.meta.url);
  const { parseMissionWriteScope, assertMissionPatchScope } = require("../../electron/workspace/mission-write-scope.cjs") as {
    parseMissionWriteScope(raw: string | undefined): Claim[] | undefined;
    assertMissionPatchScope(root: string, patch: string, scope: Claim[]): Promise<void>;
  };
  const writeScope = parseMissionWriteScope(process.env.BEICHEN_MISSION_WORKFLOW_WRITE_SCOPE);
  if (writeScope && role !== "executor") throw new Error("Only Workflow Executors can have a write scope");
  const allowedNames = new Set(["read", "grep", "find", "ls"]);
  if (role === "executor") allowedNames.add("apply_patch");
  const artifacts = process.env.BEICHEN_ARTIFACT_ACCESS === "publish";
  if (artifacts) {
    allowedNames.add("read_artifact");
    allowedNames.add("publish_artifact");
  }
  // Structured result: the worker ends by reporting a validated summary,
  // its changed files, the checks it ran (citing tool call ids) and open issues.
  const results = process.env.BEICHEN_MISSION_RESULT === "1";
  if (results) {
    const contract = require("../../electron/orchestration/task-result.cjs") as {
      TOOL: string; PARAMETERS: Record<string, unknown>; normalizeReport(input: unknown): Record<string, unknown>;
    };
    allowedNames.add(contract.TOOL);
    pi.registerTool({
      name: contract.TOOL,
      label: "Finish task",
      description: "Report this task's result to the workbench once, as your last action: a short summary, the files you changed, the checks you ran (cite the toolCallId of the tool call that proves each one) and any open issues. The host records the files you actually changed and the tool calls you actually made; unproven checks are shown as claims.",
      promptSnippet: "Report the task's structured result when the work is done",
      executionMode: "sequential",
      parameters: contract.PARAMETERS as never,
      async execute(_id, input) {
        const report = contract.normalizeReport(input);
        return { content: [{ type: "text", text: "Result recorded. Stop now; do not call more tools." }], details: { result: report } };
      },
    });
  }
  const decisions = process.env.BEICHEN_MISSION_DECISIONS === "1";
  if (decisions) {
    allowedNames.add(DECISION_TOOL);
    pi.registerTool({
      name: DECISION_TOOL,
      label: "Request owner decision",
      description: "Pause this background task and ask the workbench owner to choose one of 2–6 explicit options. Use it only when the choice changes scope, risk or the plan. The result is the selected option, or a dismissal when the owner declines to choose.",
      promptSnippet: "Ask the workbench owner to choose between explicit options",
      executionMode: "sequential",
      parameters: {
        type: "object",
        properties: {
          question: { type: "string", minLength: 1, maxLength: 480 },
          options: { type: "array", minItems: 2, maxItems: 6, items: { type: "string", minLength: 1, maxLength: 200 } },
        },
        required: ["question", "options"],
        additionalProperties: false,
      },
      async execute(_id, input, signal, _update, ctx) {
        if (ctx.mode !== "rpc" || !ctx.hasUI) throw new Error("Owner decisions are unavailable for this worker.");
        const { question, options } = input as { question: unknown; options: unknown };
        if (typeof question !== "string" || !question.trim() || question.includes("\0") || question.length > 480) {
          throw new Error("Provide one short question for the owner.");
        }
        const choices = Array.isArray(options)
          ? [...new Set(options.filter((item): item is string => typeof item === "string").map((item) => item.trim()).filter(Boolean))]
          : [];
        if (choices.length < 2 || choices.length > 6 || choices.some((item) => item.length > 200 || item.includes("\0"))) {
          throw new Error("Provide 2–6 distinct options of up to 200 characters.");
        }
        const choice = await ctx.ui.select(question.trim(), choices, { signal });
        if (choice === undefined || !choices.includes(choice)) {
          return { content: [{ type: "text", text: "The owner dismissed this decision without choosing. Do not assume an answer." }],
            details: { dismissed: true } };
        }
        return { content: [{ type: "text", text: `Owner decision: ${choice}` }], details: { choice } };
      },
    });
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
    if (ctx.mode !== "rpc" || !allowedNames.has(event.toolName)) return { block: true, reason: "This tool is unavailable in the Mission role." };
    const args = event.input as Record<string, unknown>;
    if (event.toolName === "apply_patch") {
      if (!writeScope) return;
      try {
        if (typeof args.patch !== "string") throw new Error("A scoped patch needs patch text.");
        await assertMissionPatchScope(ctx.cwd, args.patch, writeScope);
      } catch (error) {
        return { block: true, reason: error instanceof Error ? error.message : "The reviewed Workflow scope could not be verified." };
      }
      return;
    }
    if (artifacts && (event.toolName === "read_artifact" || event.toolName === "publish_artifact")) return;
    if (decisions && event.toolName === DECISION_TOOL) return;
    if (results && event.toolName === "finish_task") return;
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
