import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { isZone2TailActive, setZone2Segment } from "./kv-prefix-probe.ts";

type Scope = { sessionId: string; cwd: string };
type OperatorReply = {
  id?: string;
  status?: string;
  cause?: string;
  responses?: { id: string; choices: string[]; text?: string }[];
  enabled?: boolean;
  topic?: string;
  revision?: number;
  items?: { id: string; content: string; status: string; activeForm?: string }[];
};
type OperatorClient = { request(action: string, scope: Scope, input?: unknown, signal?: AbortSignal, timeoutMs?: number): Promise<OperatorReply> };

const identity = { type: "string", minLength: 1, maxLength: 160, pattern: "^[A-Za-z0-9_][A-Za-z0-9_.:-]*$" };
const questionParams = {
  type: "object", additionalProperties: false, required: ["questions"], properties: {
    timeoutSeconds: { type: "integer", minimum: 1, maximum: 600 },
    questions: { type: "array", minItems: 1, maxItems: 4, items: {
      type: "object", additionalProperties: false, required: ["id", "header", "question", "kind"], properties: {
        id: identity, header: { type: "string", minLength: 1, maxLength: 80 }, question: { type: "string", minLength: 1, maxLength: 900 },
        kind: { enum: ["single", "multi", "text"] }, allowOther: { type: "boolean" },
        minimum: { type: "integer", minimum: 1, maximum: 9 }, maximum: { type: "integer", minimum: 1, maximum: 9 },
        options: { type: "array", minItems: 2, maxItems: 8, items: {
          type: "object", additionalProperties: false, required: ["id", "label"], properties: {
            id: identity, label: { type: "string", minLength: 1, maxLength: 120 }, description: { type: "string", maxLength: 320 },
          },
        } },
      },
    } },
  },
};

const todoParams = {
  type: "object", additionalProperties: false, required: ["todos"], properties: {
    expectedRevision: { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
    todos: { type: "array", maxItems: 48, items: {
      type: "object", additionalProperties: false, required: ["content", "status"], properties: {
        id: identity, content: { type: "string", minLength: 1, maxLength: 240 },
        status: { enum: ["pending", "in_progress", "completed"] }, activeForm: { type: "string", maxLength: 160 },
      },
    } },
  },
};

// Provider tool-call IDs are not uniform (OpenAI Responses uses "call_x|fc_y", some providers send empty IDs).
// Keep IDs that already satisfy the host contract and map every other ID to a stable digest so retries stay idempotent.
const REQUEST_ID = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,159}$/;
function requestIdFor(toolCallId: string) {
  return typeof toolCallId === "string" && REQUEST_ID.test(toolCallId) ? toolCallId
    : `tool-${createHash("sha256").update(String(toolCallId ?? "")).digest("hex").slice(0, 48)}`;
}

function scope(ctx: ExtensionContext): Scope {
  if (ctx.mode !== "rpc") throw new Error("Operator tools require a bound Workbench RPC session");
  return { sessionId: ctx.sessionManager.getSessionId(), cwd: ctx.cwd };
}

function result(data: OperatorReply) {
  return { content: [{ type: "text" as const, text: JSON.stringify(data) }], details: data };
}

export default function operatorTools(pi: ExtensionAPI) {
  const require = createRequire(import.meta.url);
  const { createOperatorClient } = require("../../electron/operator-tools/client.cjs") as {
    createOperatorClient(input: { endpoint: string | undefined; auth: string | undefined }): OperatorClient;
  };
  const client = createOperatorClient({ endpoint: process.env.BEICHEN_OPERATOR_SOCKET, auth: process.env.BEICHEN_OPERATOR_AUTH });

  pi.registerCommand("beichen-workbench-operator", {
    description: "Verify the native Workbench question and checklist tools are bound.",
    handler: async () => {},
  });
  pi.registerCommand("grill-me", {
    description: "Start a structured decision interview. Optionally supply a topic or use off to end the interview.",
    async handler(args, ctx) {
      const current = scope(ctx);
      const argument = args.trim();
      if (argument === "off") {
        await client.request("grill", current, { enabled: false }, ctx.signal);
        ctx.ui.notify("Decision interview ended.");
        return;
      }
      let topic = argument;
      if (!topic) {
        const reply = await client.request("grill-ask", current, { requestId: randomUUID(), questions: [{
          id: "topic", header: "Decision interview", question: "What decision should we work through? Use at most 480 characters.", kind: "text",
        }] }, ctx.signal, 130_000);
        if (reply.status !== "answered") return;
        topic = reply.responses?.[0]?.text?.trim() || "";
      }
      if (!topic || topic.length > 480) {
        ctx.ui.notify("Choose a decision topic of 480 characters or fewer.", "warning");
        return;
      }
      await client.request("grill", current, { enabled: true, topic }, ctx.signal);
      ctx.ui.notify("Decision interview is ready.");
    },
  });

  pi.on("before_agent_start", async (event, ctx) => {
    if (ctx.mode !== "rpc") return;
    const mode = await client.request("grill-status", scope(ctx), undefined, ctx.signal);
    const instruction = mode.enabled && mode.topic
      ? `Decision interview for ${JSON.stringify(mode.topic)}. Use AskUserQuestion for one consequential choice at a time. Continue only after the operator answers. Record accepted decisions and follow-up steps with TodoWrite.`
      : null;
    if (isZone2TailActive()) {
      // VETO-2: Never mutate systemPrompt for /grill-me; inject strictly in ephemeral Zone 2 tail.
      setZone2Segment(ctx.sessionManager.getSessionId(), "grill-me", instruction);
      return;
    }
    if (!instruction) return;
    return { systemPrompt: `${event.systemPrompt}\n\n${instruction}` };
  });

  pi.registerTool({
    name: "AskUserQuestion", label: "Ask the user", executionMode: "sequential",
    description: "Open 1–4 structured questions in this Workbench session and wait for an actual operator response. Use single, multi, or text. Supply options only for choice questions. Do not guess an answer when the operator cancels or times out.",
    promptSnippet: "Ask an operator a structured question and wait for the answer",
    parameters: questionParams,
    async execute(id, params, signal, _onUpdate, ctx) {
      const input = params as { questions: unknown[]; timeoutSeconds?: number };
      const budget = Number.isSafeInteger(input.timeoutSeconds) ? Math.min(input.timeoutSeconds!, 600) : 120;
      return result(await client.request("ask", scope(ctx), { ...input, requestId: requestIdFor(id) }, signal, (budget + 8) * 1_000));
    },
  });

  pi.registerTool({
    name: "TodoWrite", label: "Update task checklist", executionMode: "sequential",
    description: "Replace the task checklist for this session with the ordered items. Keep stable IDs and use pending, in_progress, and completed. Pass expectedRevision from the last update when replacing an existing list.",
    promptSnippet: "Keep the session task checklist up to date",
    parameters: todoParams,
    async execute(id, params, signal, _onUpdate, ctx) {
      const input = params as { todos: unknown[]; expectedRevision?: number };
      return result(await client.request("todo", scope(ctx), { items: input.todos, expectedRevision: input.expectedRevision, requestId: requestIdFor(id) }, signal));
    },
  });
}
