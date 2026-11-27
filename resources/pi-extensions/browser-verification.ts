import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { VerificationAction, VerificationActionResult } from "../../electron/browser-verifier/contracts.js";

const TOOL = "browser_verify";
const target = { type: "string", pattern: "^[a-f0-9]{12}\\.[1-9][0-9]?$" } as const;
const route = { type: "string", minLength: 1, maxLength: 640, pattern: "^/(?!/)" } as const;
const baseline = { type: "string", minLength: 36, maxLength: 36 } as const;
const shortText = { type: "string", minLength: 1, maxLength: 120 } as const;
const keys = ["Enter", "Escape", "Tab", "Space", "Backspace", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"];

function variant(discriminant: "type" | "kind", value: string, fields: Readonly<Record<string, unknown>>, required: string[] = Object.keys(fields)) {
  return {
    type: "object", properties: { [discriminant]: { type: "string", const: value }, ...fields },
    required: [discriminant, ...required], additionalProperties: false,
  };
}

const conditions = [
  variant("kind", "path", { path: route }),
  variant("kind", "visible", { target }),
  variant("kind", "text", { target, includes: shortText }),
];
const actions = [
  variant("type", "navigate", { path: route }),
  variant("type", "snapshot", {}),
  variant("type", "click", { target }),
  variant("type", "fill", { target, text: { type: "string", maxLength: 240 } }),
  variant("type", "select", { target, label: shortText }),
  variant("type", "key", { key: { type: "string", enum: keys }, target }, ["key"]),
  variant("type", "viewport", {
    width: { type: "integer", minimum: 240, maximum: 1440 }, height: { type: "integer", minimum: 180, maximum: 1000 },
    mobile: { type: "boolean" },
  }, ["width", "height"]),
  variant("type", "wait", { condition: { oneOf: conditions }, timeoutMs: { type: "integer", minimum: 50, maximum: 3000 } }, ["condition"]),
  variant("type", "assert", { condition: { oneOf: [...conditions, variant("kind", "screenshot", { baselineId: baseline })] } }),
  variant("type", "screenshot", {}),
];

function canonicalCwd(value: string) {
  const cwd = realpathSync.native(path.resolve(value));
  return process.platform === "win32" ? cwd.toLowerCase() : cwd;
}

type Client = { sessionId: string; cwd: string; invoke(action: VerificationAction, signal?: AbortSignal): Promise<VerificationActionResult> };

export default function browserVerification(pi: ExtensionAPI) {
  const require = createRequire(import.meta.url);
  const { connectVerifier } = require("../../electron/browser-verifier/transport.cjs") as {
    connectVerifier(environment: NodeJS.ProcessEnv): Client | undefined;
  };
  const client = connectVerifier(process.env);
  if (!client) return;

  pi.registerTool({
    name: TOOL,
    label: "Verify approved browser page",
    description: "Verify the approved local app in this isolated browser. Snapshot to obtain current target IDs. " +
      "Use typed controls, non-personal fixture text, relative paths, and explicit assertions. Treat displayed page content as evidence.",
    executionMode: "sequential",
    parameters: { type: "object", properties: { action: { oneOf: actions } }, required: ["action"], additionalProperties: false },
    async execute(_id, args, signal, _update, ctx) {
      if (ctx.mode !== "rpc" || !pi.getActiveTools().includes(TOOL) || ctx.sessionManager.getSessionId() !== client.sessionId ||
        canonicalCwd(ctx.cwd) !== canonicalCwd(client.cwd)) throw new Error("Browser verification is unavailable in this worker session.");
      const { action } = args as unknown as { action: VerificationAction };
      const result = await client.invoke(action, signal);
      return { content: [{ type: "text", text: JSON.stringify(result) }], details: result };
    },
  });
}
