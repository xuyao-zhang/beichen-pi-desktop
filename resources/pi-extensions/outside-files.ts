import { createHash } from "node:crypto";
import { createConnection } from "node:net";
import path from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

// Outside-Worktree file access goes through the desktop broker. The broker
// shows the exact file, action and digests in a docked approval card, applies
// saved project grants only to the same file identity, and performs the read
// or verified replacement itself. This process never opens the outside file.

const TOOL = "beichen_outside_file";
const KEY = Symbol.for("beichen.outside-file.endpoint");
const PIPE = /^\\\\\.\\pipe\\beichen-outside-[a-f0-9]{32}$/;
const MAX_FILE = 256 * 1024;
const MAX_RESPONSE = 400 * 1024;
const REQUEST_MS = 155_000;

type Endpoint = { address: string; proof: string };
type Outcome = { id: string; action: "read" | "update"; file: string; state: string; sha?: string; reason?: string; authorization?: string; data?: string };
const native = globalThis as typeof globalThis & { [KEY]?: Endpoint };

function receiveEndpoint(): Endpoint | undefined {
  const address = process.env.BEICHEN_OUTSIDE_FILE_PIPE;
  const proof = process.env.BEICHEN_OUTSIDE_FILE_PROOF;
  delete process.env.BEICHEN_OUTSIDE_FILE_PIPE;
  delete process.env.BEICHEN_OUTSIDE_FILE_PROOF;
  if (!address && !proof) return native[KEY];
  const valid = typeof address === "string" && typeof proof === "string" && /^[a-f0-9]{64}$/.test(proof) &&
    (process.platform === "win32" ? PIPE.test(address) :
      path.isAbsolute(address) && /^beichen-outside-[a-f0-9]{32}\.sock$/.test(path.basename(address)));
  if (!valid) {
    delete native[KEY];
    return undefined;
  }
  return native[KEY] = { address: address!, proof: proof! };
}

function call(endpoint: Endpoint, scope: { sessionId: string; cwd: string }, request: Record<string, string>, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const wire = JSON.stringify({ v: 1, proof: endpoint.proof, sessionId: scope.sessionId, cwd: scope.cwd, request }) + "\n";
  return new Promise<Outcome>((resolve, reject) => {
    const socket = createConnection(endpoint.address);
    const parts: Buffer[] = [];
    let bytes = 0;
    let done = false;
    const cancel = () => settle(undefined, new Error("escalation_cancelled"));
    const timer = setTimeout(() => settle(undefined, new Error("escalation_expired")), REQUEST_MS);
    function settle(value?: Outcome, failure?: Error) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      // Closing the connection cancels a request that is still pending.
      socket.destroy();
      if (failure) reject(failure);
      else resolve(value!);
    }
    signal?.addEventListener("abort", cancel, { once: true });
    socket.once("connect", () => socket.write(wire));
    socket.once("error", () => settle(undefined, new Error("escalation_unavailable")));
    socket.once("close", () => settle(undefined, new Error("escalation_unavailable")));
    socket.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > MAX_RESPONSE) { settle(undefined, new Error("escalation_result_limit")); return; }
      parts.push(chunk);
      const data = Buffer.concat(parts);
      const end = data.indexOf(10);
      if (end === -1) return;
      let reply: { v?: number; ok?: boolean; error?: string; result?: Outcome };
      try { reply = JSON.parse(data.subarray(0, end).toString("utf8")); }
      catch { settle(undefined, new Error("escalation_unavailable")); return; }
      if (reply.v !== 1 || typeof reply.ok !== "boolean") settle(undefined, new Error("escalation_unavailable"));
      else if (!reply.ok || !reply.result) settle(undefined, new Error(/^escalation_[a-z_]{1,56}$/.test(reply.error ?? "") ? reply.error : "escalation_unavailable"));
      else settle(reply.result);
    });
  });
}

const STATE_TEXT: Record<string, string> = {
  denied: "The user denied this outside-Worktree file request. Nothing was read or changed.",
  expired: "The approval request expired before a decision. Nothing was read or changed.",
  cancelled: "The outside-Worktree file request was cancelled. Nothing was read or changed.",
  failed: "The broker could not complete the approved outside-Worktree file request.",
  "recovery-required": "The replacement was interrupted and is held for review in the approval panel.",
};

export default function outsideFiles(pi: ExtensionAPI) {
  const endpoint = receiveEndpoint();
  if (!endpoint) return;
  const scope = (ctx: ExtensionContext) => {
    if (ctx.mode !== "rpc" || !pi.getActiveTools().includes(TOOL)) throw new Error("Outside-Worktree file approval is unavailable in this session.");
    return { sessionId: ctx.sessionManager.getSessionId(), cwd: ctx.cwd };
  };

  pi.registerTool({
    name: TOOL,
    label: "Outside-Worktree file (approval required)",
    description: "Read or replace one existing regular local file outside the current Worktree. The user reviews each request " +
      "in a docked approval card unless they saved a grant for this exact file and action. Use read first; an update " +
      "must supply the full new UTF-8 content and the SHA-256 returned by the read. Protected user, app and system paths are refused.",
    promptSnippet: "Request user approval to read or update a file outside the Worktree",
    executionMode: "sequential",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["read", "update"] },
        path: { type: "string", minLength: 3, maxLength: 4096, description: "Absolute local path of an existing file" },
        content: { type: "string", maxLength: MAX_FILE, description: "Complete new UTF-8 content (update only)" },
        expected_sha256: { type: "string", pattern: "^[a-f0-9]{64}$", description: "SHA-256 from the preceding read (update only)" },
      },
      required: ["action", "path"],
      additionalProperties: false,
    },
    async execute(_id, args, signal, _update, ctx) {
      const input = args as unknown as { action: "read" | "update"; path: string; content?: string; expected_sha256?: string };
      const current = scope(ctx);
      let request: Record<string, string>;
      if (input.action === "read") {
        if (input.content !== undefined || input.expected_sha256 !== undefined) throw new Error("A read takes only a path.");
        request = { action: "read", file: input.path };
      } else {
        if (typeof input.content !== "string" || typeof input.expected_sha256 !== "string") {
          throw new Error("An update needs the complete new content and the SHA-256 from a read.");
        }
        const bytes = Buffer.from(input.content, "utf8");
        if (bytes.length > MAX_FILE) throw new Error("The replacement exceeds the 256 KiB outside-file limit.");
        request = { action: "update", file: input.path, expectedSha: input.expected_sha256, data: bytes.toString("base64") };
      }
      const outcome = await call(endpoint, current, request, signal);
      if (outcome.state !== "completed") {
        throw new Error(STATE_TEXT[outcome.state] ?? "The outside-Worktree file request did not complete.");
      }
      if (input.action === "read") {
        const bytes = Buffer.from(outcome.data ?? "", "base64");
        const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
        const sha = createHash("sha256").update(bytes).digest("hex");
        return {
          content: [{ type: "text", text: `Approved read of ${outcome.file} (${bytes.length} bytes, sha256 ${sha}).\n\n${text}` }],
          details: { action: "read", file: outcome.file, sha256: sha, bytes: bytes.length, authorization: outcome.authorization },
        };
      }
      return {
        content: [{ type: "text", text: `Approved update of ${outcome.file} completed (sha256 ${outcome.sha ?? "unknown"}).` }],
        details: { action: "update", file: outcome.file, sha256: outcome.sha, authorization: outcome.authorization },
      };
    },
  });
}
