import { realpath } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { CodeReviewWorkerGrant } from "../../electron/code-review/contracts.d.ts";

const names = ["read_review_diff", "record_review_finding"];
const require = createRequire(import.meta.url);
const hex = { type: "string", pattern: "^[a-f0-9]{64}$" };
const connection = Symbol.for("beichen.code-review.worker-binding");
type Binding = { database: string; reviewId: string; taskId: string; token: string };
type Store = {
  activate(authority: CodeReviewWorkerGrant): void;
  publish(authority: CodeReviewWorkerGrant, input: unknown): unknown;
  close(): void;
};
const processBinding = globalThis as typeof globalThis & { [connection]?: Binding };

function loadBinding() {
  const env = ["BEICHEN_CODE_REVIEW_DB", "BEICHEN_CODE_REVIEW_ID", "BEICHEN_CODE_REVIEW_TASK_ID", "BEICHEN_CODE_REVIEW_TOKEN"];
  const [database, reviewId, taskId, token] = env.map((key) => process.env[key]);
  for (const key of Object.keys(process.env)) if (/^BEICHEN_CODE_REVIEW_/i.test(key)) delete process.env[key];
  if (process.env.BEICHEN_MISSION_ROLE !== "reviewer") return undefined;
  if (!database && !reviewId && !taskId && !token) return processBinding[connection];
  if (!database || !path.isAbsolute(database) || !reviewId || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(reviewId) ||
      !taskId || !/^[a-z0-9][a-z0-9._-]{0,127}$/i.test(taskId) || !token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return undefined;
  return processBinding[connection] = { database, reviewId, taskId, token };
}

export default function reviewTools(pi: ExtensionAPI) {
  const binding = loadBinding();
  if (!binding) return;
  const database = binding.database;
  const { CodeReviewStore } = require("../../electron/code-review/store.cjs") as { CodeReviewStore: new (file: string) => Store };
  const { readReviewDiff } = require("../../electron/code-review/worker.cjs") as {
    readReviewDiff(store: Store, authority: CodeReviewWorkerGrant, input: unknown): unknown;
  };
  let grant: CodeReviewWorkerGrant | undefined;
  function bound(ctx: ExtensionContext) {
    if (!grant || ctx.mode !== "rpc" || path.relative(grant.cwd, ctx.cwd) || ctx.sessionManager.getSessionId() !== grant.sessionId) {
      throw new Error("code_review_worker_scope_unavailable");
    }
    return grant;
  }
  function withStore<T>(action: (store: Store) => T): T {
    const store = new CodeReviewStore(database);
    try { return action(store); }
    finally { store.close(); }
  }

  pi.on("session_start", async (_event, ctx) => {
    grant = undefined;
    if (ctx.mode !== "rpc" || pi.getActiveTools().length !== names.length || names.some((name) => !pi.getActiveTools().includes(name))) return;
    const cwd = await realpath(ctx.cwd);
    const relative = path.relative(cwd, binding.database);
    if (!relative || (relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative))) {
      throw new Error("code_review_storage_unavailable");
    }
    const authority = { reviewId: binding.reviewId, taskId: binding.taskId, cwd, sessionId: ctx.sessionManager.getSessionId(), token: binding.token };
    withStore((store) => store.activate(authority));
    grant = authority;
    pi.registerCommand("beichen-code-review-scope", {
      description: "Verify the bound read-only Diff snapshot and findings tools",
      handler: async (_args, context) => { context.ui.notify("The reviewed Git Diff snapshot is available.", "info"); },
    });
  });
  pi.on("session_shutdown", () => { grant = undefined; });
  pi.on("tool_call", (event, ctx) => {
    if (!names.includes(event.toolName)) return { block: true, reason: "This tool is outside the Code Review scope." };
    try { bound(ctx); }
    catch { return { block: true, reason: "The Git Diff snapshot scope has changed." }; }
  });
  pi.registerTool({
    name: names[0], label: "Read reviewed Git Diff",
    description: "Read the captured Git Diff. Start with file summaries. Supply a file ID for hunks and a hunk ID for its exact lines. Continue from nextOffset.",
    executionMode: "sequential",
    parameters: { type: "object", additionalProperties: false, properties: { fileId: hex, hunkId: hex,
      offset: { type: "integer", minimum: 0, maximum: 12_000 } } },
    async execute(_id, input, signal, _update, ctx) {
      signal?.throwIfAborted();
      const authority = bound(ctx);
      const result = withStore((store) => readReviewDiff(store, authority, input));
      return { content: [{ type: "text", text: JSON.stringify(result) }], details: undefined };
    },
  });
  pi.registerTool({
    name: names[1], label: "Record Code Review finding",
    description: "Save a grounded finding against an exact line, quote and revision from the reviewed Diff. Report the defect and its consequence.",
    executionMode: "sequential",
    parameters: {
      type: "object", required: ["fileId", "revision", "hunkId", "side", "line", "quote", "severity", "title", "body"], additionalProperties: false,
      properties: { fileId: hex, revision: hex, hunkId: hex, side: { type: "string", enum: ["old", "new"] },
        line: { type: "integer", minimum: 1 }, quote: { type: "string", maxLength: 8000 },
        severity: { type: "string", enum: ["critical", "high", "medium", "low"] },
        title: { type: "string", minLength: 1, maxLength: 120 }, body: { type: "string", minLength: 1, maxLength: 3000 } },
    },
    async execute(_id, input, signal, _update, ctx) {
      signal?.throwIfAborted();
      const authority = bound(ctx);
      const result = withStore((store) => store.publish(authority, input));
      return { content: [{ type: "text", text: "Recorded the anchored finding." }], details: result };
    },
  });
}
