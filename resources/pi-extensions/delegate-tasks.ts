import { createConnection } from "node:net";
import path from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

// delegate_task: hand a scoped, read-only sub-task to a fresh worker through
// the trusted desktop host. The worker starts without this conversation's
// history, runs as a Mission in its own managed checkout, and only a bounded
// structured result comes back. Aborting this tool (Stop) cancels the worker.

const TOOL = "delegate_task";
const KEY = Symbol.for("beichen.delegate.endpoint");
const PIPE = /^\\\\\.\\pipe\\beichen-delegate-[a-f0-9]{32}$/;
const MAX_RESPONSE = 64 * 1024;
const PER_RUN = 3;

type Endpoint = { address: string; proof: string };
type Check = { label: string; state: string; evidence: string };
type Result = {
  missionId: string; taskId: string; role: string; title: string; state: string; reason?: string;
  summary?: string; handoff?: string; openIssues: string[]; checks: Check[]; toolCalls: number;
};
const native = globalThis as typeof globalThis & { [KEY]?: Endpoint };

function receiveEndpoint(): Endpoint | undefined {
  const address = process.env.BEICHEN_DELEGATE_PIPE;
  const proof = process.env.BEICHEN_DELEGATE_PROOF;
  delete process.env.BEICHEN_DELEGATE_PIPE;
  delete process.env.BEICHEN_DELEGATE_PROOF;
  if (!address && !proof) return native[KEY];
  const valid = typeof address === "string" && typeof proof === "string" && /^[a-f0-9]{64}$/.test(proof) &&
    (process.platform === "win32" ? PIPE.test(address) :
      path.isAbsolute(address) && /^beichen-delegate-[a-f0-9]{32}\.sock$/.test(path.basename(address)));
  if (!valid) {
    delete native[KEY];
    return undefined;
  }
  return native[KEY] = { address: address!, proof: proof! };
}

function call(endpoint: Endpoint, scope: { sessionId: string; cwd: string }, request: Record<string, string>, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const wire = JSON.stringify({ v: 1, proof: endpoint.proof, sessionId: scope.sessionId, cwd: scope.cwd, request }) + "\n";
  return new Promise<Result>((resolve, reject) => {
    const socket = createConnection(endpoint.address);
    const parts: Buffer[] = [];
    let bytes = 0;
    let done = false;
    const cancel = () => settle(undefined, new Error("delegation_cancelled"));
    function settle(value?: Result, failure?: Error) {
      if (done) return;
      done = true;
      signal?.removeEventListener("abort", cancel);
      // Closing the connection cancels the delegated worker.
      socket.destroy();
      if (failure) reject(failure);
      else resolve(value!);
    }
    signal?.addEventListener("abort", cancel, { once: true });
    socket.once("connect", () => socket.write(wire));
    socket.once("error", () => settle(undefined, new Error("delegation_unavailable")));
    socket.once("close", () => settle(undefined, new Error("delegation_unavailable")));
    socket.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > MAX_RESPONSE) { settle(undefined, new Error("delegation_result_limit")); return; }
      parts.push(chunk);
      const data = Buffer.concat(parts);
      const end = data.indexOf(10);
      if (end === -1) return;
      let reply: { v?: number; ok?: boolean; error?: string; result?: Result };
      try { reply = JSON.parse(data.subarray(0, end).toString("utf8")); }
      catch { settle(undefined, new Error("delegation_unavailable")); return; }
      if (reply.v !== 1 || typeof reply.ok !== "boolean") settle(undefined, new Error("delegation_unavailable"));
      else if (!reply.ok || !reply.result) settle(undefined, new Error(/^delegation_[a-z_]{1,56}$/.test(reply.error ?? "") ? reply.error : "delegation_unavailable"));
      else settle(reply.result);
    });
  });
}

function format(result: Result) {
  const lines = [`Delegated ${result.role} task "${result.title}" ${result.state}${result.reason ? ` (${result.reason})` : ""}.`];
  lines.push(result.summary ? "Summary: " + result.summary : "The worker reported no structured result.");
  if (result.handoff) lines.push("Handoff: " + result.handoff);
  if (result.checks.length) lines.push("Checks:", ...result.checks.map((check) => `- ${check.state}${check.evidence === "bound" ? "" : " (" + check.evidence + ")"}: ${check.label}`));
  if (result.openIssues.length) lines.push("Open issues:", ...result.openIssues.map((item) => "- " + item));
  lines.push(`Mission ${result.missionId} · ${result.toolCalls} worker tool calls.`);
  return lines.join("\n");
}

export default function delegateTasks(pi: ExtensionAPI) {
  const endpoint = receiveEndpoint();
  if (!endpoint) return;
  let used = 0;
  pi.on("agent_start", () => { used = 0; });
  const scope = (ctx: ExtensionContext) => {
    if (ctx.mode !== "rpc" || !pi.getActiveTools().includes(TOOL)) throw new Error("Delegation is unavailable in this session.");
    return { sessionId: ctx.sessionManager.getSessionId(), cwd: ctx.cwd };
  };
  pi.registerTool({
    name: TOOL,
    label: "Delegate task",
    description: "Hand a scoped, read-only sub-task (research or review) to a fresh worker that does not see this conversation. Use it to keep large reads out of your context: the worker investigates in its own checkout and returns a short structured result (summary, checks, open issues). At most three delegations per turn; they can run in parallel.",
    promptSnippet: "Delegate a read-only research or review sub-task to a fresh worker",
    parameters: {
      type: "object",
      properties: {
        role: { type: "string", enum: ["research", "reviewer"] },
        title: { type: "string", minLength: 1, maxLength: 120 },
        instructions: { type: "string", minLength: 1, maxLength: 8_000, description: "Everything the worker needs: it has no access to this conversation." },
      },
      required: ["role", "title", "instructions"],
      additionalProperties: false,
    },
    async execute(_id, input, signal, _update, ctx) {
      const current = scope(ctx);
      if (used >= PER_RUN) throw new Error(`At most ${PER_RUN} delegations per turn.`);
      used += 1;
      const { role, title, instructions } = input as unknown as { role: string; title: string; instructions: string };
      const result = await call(endpoint, current, { role, title, instructions }, signal);
      return { content: [{ type: "text", text: format(result) }], details: result };
    },
  });
}
