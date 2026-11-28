import { createConnection } from "node:net";
import path from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

// browser_check: open an approved local page in Beichen's isolated verifier
// browser, run a few bounded actions that name controls by visible label, and
// get back evidence: the verdict, each step, console errors, failed requests
// and screenshot IDs. The person approves each local origin once per session.
// Aborting this tool (Stop) cancels the browser run.

const TOOL = "browser_check";
const KEY = Symbol.for("beichen.browser-check.endpoint");
const PIPE = /^\\\\\.\\pipe\\beichen-browser-check-[a-f0-9]{32}$/;
const MAX_RESPONSE = 64 * 1024;

type Endpoint = { address: string; proof: string };
type Item = { message: string; url: string; status?: number; count: number };
type Step = { index: number; type: string; passed: boolean; path: string; failure?: string; label?: string;
  errors?: { console: number; network: number }; screenshot?: string };
type Result = {
  verdict: "passed" | "failed" | "unverified" | "cancelled"; url: string; recordingId: string;
  discovered?: { origin: string; source: string }; steps: Step[];
  console: { errors: number; items: Item[] }; network: { failures: number; items: Item[] }; blocked: number;
  screenshots: Array<{ id: string; width: number; height: number }>;
  page: { controls: Array<{ role: string; label: string }> };
};
const native = globalThis as typeof globalThis & { [KEY]?: Endpoint };

function receiveEndpoint(): Endpoint | undefined {
  const address = process.env.BEICHEN_BROWSER_CHECK_PIPE;
  const proof = process.env.BEICHEN_BROWSER_CHECK_PROOF;
  delete process.env.BEICHEN_BROWSER_CHECK_PIPE;
  delete process.env.BEICHEN_BROWSER_CHECK_PROOF;
  if (!address && !proof) return native[KEY];
  const valid = typeof address === "string" && typeof proof === "string" && /^[a-f0-9]{64}$/.test(proof) &&
    (process.platform === "win32" ? PIPE.test(address) :
      path.isAbsolute(address) && /^beichen-browser-check-[a-f0-9]{32}\.sock$/.test(path.basename(address)));
  if (!valid) {
    delete native[KEY];
    return undefined;
  }
  return native[KEY] = { address: address!, proof: proof! };
}

function call(endpoint: Endpoint, scope: { sessionId: string; cwd: string }, request: unknown, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const wire = JSON.stringify({ v: 1, proof: endpoint.proof, sessionId: scope.sessionId, cwd: scope.cwd, request }) + "\n";
  return new Promise<Result>((resolve, reject) => {
    const socket = createConnection(endpoint.address);
    const parts: Buffer[] = [];
    let bytes = 0;
    let done = false;
    const cancel = () => settle(undefined, new Error("browser_check_cancelled"));
    function settle(value?: Result, failure?: Error) {
      if (done) return;
      done = true;
      signal?.removeEventListener("abort", cancel);
      // Closing the connection cancels the browser run.
      socket.destroy();
      if (failure) reject(failure);
      else resolve(value!);
    }
    signal?.addEventListener("abort", cancel, { once: true });
    socket.once("connect", () => socket.write(wire));
    socket.once("error", () => settle(undefined, new Error("browser_check_unavailable")));
    socket.once("close", () => settle(undefined, new Error("browser_check_unavailable")));
    socket.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > MAX_RESPONSE) { settle(undefined, new Error("browser_check_result_limit")); return; }
      parts.push(chunk);
      const data = Buffer.concat(parts);
      const end = data.indexOf(10);
      if (end === -1) return;
      let reply: { v?: number; ok?: boolean; error?: string; result?: Result };
      try { reply = JSON.parse(data.subarray(0, end).toString("utf8")); }
      catch { settle(undefined, new Error("browser_check_unavailable")); return; }
      if (reply.v !== 1 || typeof reply.ok !== "boolean") settle(undefined, new Error("browser_check_unavailable"));
      else if (!reply.ok || !reply.result) settle(undefined, new Error(/^browser_check_[a-z_]{1,56}$/.test(reply.error ?? "") ? reply.error : "browser_check_unavailable"));
      else settle(reply.result);
    });
  });
}

function format(result: Result) {
  const lines = [`Browser check ${result.verdict}: ${result.url} (recording ${result.recordingId}).`];
  if (result.discovered) lines.push(`Checked the project's ${result.discovered.source} dev server ${result.discovered.origin}.`);
  lines.push("Steps: " + result.steps.map((step) => `${step.index} ${step.type}${step.label ? ` "${step.label}"` : ""} ${step.passed ? "passed" : "failed" + (step.failure ? " (" + step.failure + ")" : "")}`).join("; "));
  if (result.console.errors) lines.push(`Console errors (${result.console.errors}):`, ...result.console.items.map((item) => `- ${item.message} · ${item.url}${item.count > 1 ? " ×" + item.count : ""}`));
  if (result.network.failures) lines.push(`Failed requests (${result.network.failures}):`, ...result.network.items.map((item) => `- ${item.status ?? item.message} ${item.url}${item.count > 1 ? " ×" + item.count : ""}`));
  if (!result.console.errors && !result.network.failures) lines.push("No console errors or failed requests.");
  if (result.blocked) lines.push(`${result.blocked} requests outside the approved origin were blocked.`);
  if (result.screenshots.length) lines.push("Screenshots: " + result.screenshots.map((shot) => `${shot.id} ${shot.width}×${shot.height}`).join(", "));
  if (result.page.controls.length) lines.push("Page controls: " + result.page.controls.map((control) => `${control.role} "${control.label}"`).join(", "));
  return lines.join("\n");
}

export default function browserCheck(pi: ExtensionAPI) {
  const endpoint = receiveEndpoint();
  if (!endpoint) return;
  const scope = (ctx: ExtensionContext) => {
    if (ctx.mode !== "rpc" || !pi.getActiveTools().includes(TOOL)) throw new Error("Browser checks are unavailable in this session.");
    return { sessionId: ctx.sessionManager.getSessionId(), cwd: ctx.cwd };
  };
  const label = { type: "string", minLength: 1, maxLength: 120, description: "The control's visible label, as listed in Page controls." };
  pi.registerTool({
    name: TOOL,
    label: "Browser check",
    description: "Open a local page (http://127.0.0.1, localhost or [::1]) in an isolated browser and check it: run up to 16 actions that name controls by their visible label, then get the verdict, every step, console errors, failed requests and screenshot IDs. Any console error or failed request fails the check. Omit url to check the project's local dev server. The person approves each local origin once per session. Use it after UI changes, then fix what it reports and check again.",
    promptSnippet: "Check a local web page for console errors, failed requests and expected text",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string", maxLength: 2048, description: "A loopback URL without query or hash, for example http://127.0.0.1:5173/. Omit it to use the project's dev server." },
        viewport: { type: "object", properties: { width: { type: "integer", minimum: 240, maximum: 1440 }, height: { type: "integer", minimum: 180, maximum: 1000 },
          mobile: { type: "boolean" } }, required: ["width", "height"], additionalProperties: false },
        // One shape for every action; the host accepts only the fields each type uses:
        // navigate{path} click{label,role?} fill{label,text} select{label,option} key{key,label?}
        // expect{text} wait{text,timeoutMs?} viewport{width,height,mobile?} screenshot{} snapshot{}.
        actions: { type: "array", maxItems: 16, items: { type: "object", properties: {
          type: { type: "string", enum: ["navigate", "click", "fill", "select", "key", "expect", "wait", "viewport", "screenshot", "snapshot"] },
          path: { type: "string", maxLength: 640 }, label, role: { type: "string", enum: ["button", "link", "input", "select"] },
          text: { type: "string", maxLength: 240, description: "fill: the value to enter; expect/wait: visible page text." },
          option: { type: "string", maxLength: 120 },
          key: { type: "string", enum: ["Enter", "Escape", "Tab", "Space", "Backspace", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"] },
          timeoutMs: { type: "integer", minimum: 50, maximum: 3000 },
          width: { type: "integer", minimum: 240, maximum: 1440 }, height: { type: "integer", minimum: 180, maximum: 1000 }, mobile: { type: "boolean" },
        }, required: ["type"], additionalProperties: false } },
      },
      additionalProperties: false,
    },
    async execute(_id, input, signal, _update, ctx) {
      const current = scope(ctx);
      const result = await call(endpoint, current, input, signal);
      return { content: [{ type: "text", text: format(result) }], details: result };
    },
  });
}
