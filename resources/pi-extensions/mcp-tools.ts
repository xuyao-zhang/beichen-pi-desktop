import { createConnection } from "node:net";
import path from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const KEY = Symbol.for("beichen.mcp.broker.lease");
const ENV = ["BEICHEN_MCP_BROKER_SOCKET", "BEICHEN_MCP_BROKER_BINDING", "BEICHEN_MCP_BROKER_TOKEN"] as const;
const MAX_RESPONSE = 4 * 1024 * 1024 + 8192;
const MAX_REQUEST = 384 * 1024;
const MAX_TEXT_OUTPUT = 96_000;

type Lease = { address: string; binding: string; token: string; sequence: number };
type Scope = { cwd: string; sessionId: string };
type Operation =
  | { operation: "catalog" }
  | { operation: "definitions"; serverId: string }
  | { operation: "call"; serverId: string; name: string; args?: Record<string, unknown> };

const native = globalThis as typeof globalThis & { [KEY]?: Lease };

function receiveBinding(): Lease | undefined {
  const [address, binding, token] = ENV.map((name) => process.env[name]);
  for (const name of Object.keys(process.env)) if (/^BEICHEN_MCP_BROKER_/i.test(name)) delete process.env[name];
  if (!address && !binding && !token) return native[KEY];
  const sidecar = address && (process.platform === "win32"
    ? /^\\\\\.\\pipe\\beichen-mcp-[a-f0-9-]{36}$/.test(address)
    : path.isAbsolute(address) && path.basename(address) === "agent.sock" && /^beichen-mcp-/.test(path.basename(path.dirname(address))));
  if (!sidecar || !address || !binding || !/^[a-f0-9-]{36}$/.test(binding) || !token || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
    delete native[KEY];
    return undefined;
  }
  return native[KEY] = { address, binding, token, sequence: 0 };
}

function request(lease: Lease, scope: Scope, operation: Operation, signal?: AbortSignal): Promise<unknown> {
  signal?.throwIfAborted();
  const request = JSON.stringify({ v: 1, binding: lease.binding, token: lease.token, sequence: ++lease.sequence, ...scope, ...operation });
  if (Buffer.byteLength(request) > MAX_REQUEST) throw new Error("mcp_broker_request_limit");
  return new Promise((resolve, reject) => {
    const socket = createConnection(lease.address);
    const parts: Buffer[] = [];
    let bytes = 0;
    let terminal = false;
    const cancel = () => settle(undefined, new Error("mcp_broker_request_cancelled"));
    const timer = setTimeout(() => settle(undefined, new Error("mcp_broker_request_timeout")), 123_000);
    function settle(result?: unknown, failure?: Error) {
      if (terminal) return;
      terminal = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      socket.destroy();
      if (failure) reject(failure);
      else resolve(result);
    }
    socket.once("connect", () => socket.write(request + "\n"));
    socket.once("error", () => settle(undefined, new Error("mcp_broker_unavailable")));
    socket.once("close", () => settle(undefined, new Error("mcp_broker_unavailable")));
    socket.on("data", (chunk: Buffer) => {
      const index = chunk.indexOf(10);
      bytes += index === -1 ? chunk.length : index;
      if (bytes > MAX_RESPONSE) { settle(undefined, new Error("mcp_broker_response_limit")); return; }
      if (index === -1) { parts.push(chunk); return; }
      parts.push(chunk.subarray(0, index));
      try {
        const reply = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(parts)));
        if (reply?.v !== 1 || typeof reply.ok !== "boolean" || index !== chunk.length - 1) throw new Error();
        if (reply.ok) settle(reply.result);
        else settle(undefined, new Error(typeof reply.issue === "string" && /^[a-z][a-z_]{1,63}$/.test(reply.issue)
          ? reply.issue : "mcp_broker_unavailable"));
      } catch {
        settle(undefined, new Error("mcp_broker_response_invalid"));
      }
    });
    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted) cancel();
  });
}

function scoped(ctx: ExtensionContext): Scope {
  const sessionId = ctx.sessionManager.getSessionId();
  if (ctx.mode !== "rpc" || !/^[A-Za-z0-9_-]{1,128}$/.test(sessionId) || !path.isAbsolute(ctx.cwd)) {
    throw new Error("mcp_broker_scope_mismatch");
  }
  return { cwd: ctx.cwd, sessionId };
}

function visibleResult(reply: unknown) {
  const result = reply as { content?: unknown[]; structuredContent?: unknown; isError?: boolean };
  if (!result || !Array.isArray(result.content)) throw new Error("mcp_broker_response_invalid");
  const content: ({ type: "text"; text: string } | { type: "image"; mimeType: string; data: string })[] = [];
  let left = MAX_TEXT_OUTPUT;
  let truncated = false;
  function addText(text: string) {
    if (text.length > left) truncated = true;
    if (left > 0 && text) {
      const accepted = text.slice(0, left).replace(/[\uD800-\uDBFF]$/, "");
      content.push({ type: "text", text: accepted });
      left -= text.length;
    }
  }
  for (const entry of result.content) {
    const block = entry as { type?: string; text?: string; data?: string; mimeType?: string };
    if (block?.type === "text" && typeof block.text === "string") addText(block.text);
    else if (block?.type === "image" && typeof block.data === "string" && typeof block.mimeType === "string" &&
      /^image\/(?:png|jpeg|gif|webp)$/.test(block.mimeType) && /^\S+$/.test(block.data)) {
      content.push({ type: "image", mimeType: block.mimeType, data: block.data });
    } else if (block?.type === "resource_link" || block?.type === "resource") {
      addText(JSON.stringify(entry));
    } else if (block?.type === "audio") {
      addText("[MCP returned audio]");
    } else {
      addText("[MCP returned a content type unavailable in Pi]");
    }
  }
  if (result.structuredContent !== undefined) addText(JSON.stringify(result.structuredContent));
  if (truncated) content.push({ type: "text", text: "[MCP text output reached the size limit]" });
  if (result.isError) {
    const detail = content.find((block) => block.type === "text");
    throw new Error(detail?.type === "text" ? "MCP tool failed. " + detail.text.slice(0, 3500) : "MCP tool failed.");
  }
  return { content, details: { truncated } };
}

export default function managedMcp(pi: ExtensionAPI) {
  const lease = receiveBinding();
  if (!lease) return;
  pi.registerCommand("beichen-mcp-status", {
    description: "Inspect the bound MCP broker capability",
    handler: async (_args, ctx) => { ctx.ui.notify("The MCP broker is available for approved tools.", "info"); },
  });
  const server = { type: "string", pattern: "^[a-f0-9]{64}$" };

  pi.registerTool({
    name: "mcp_list", label: "List approved MCP tools",
    description: "List enabled MCP servers. Provide a server ID to lazily retrieve the current schemas for its approved tools.",
    executionMode: "sequential",
    parameters: { type: "object", properties: { serverId: server }, additionalProperties: false },
    async execute(_id, raw, signal, _onUpdate, ctx) {
      const { serverId } = raw as { serverId?: string };
      const result = await request(lease, scoped(ctx), serverId === undefined
        ? { operation: "catalog" }
        : { operation: "definitions", serverId }, signal);
      return { content: [{ type: "text", text: JSON.stringify(result) }], details: undefined };
    },
  });
  pi.registerTool({
    name: "mcp_call", label: "Call an approved MCP tool",
    description: "Call a named tool with its arguments on an approved MCP server. Discover available server IDs and schemas with mcp_list.",
    executionMode: "sequential",
    parameters: { type: "object", properties: { serverId: server, name: { type: "string", pattern: "^[A-Za-z0-9_.:-]{1,128}$" },
      args: { type: "object" } }, required: ["serverId", "name"], additionalProperties: false },
    async execute(_id, raw, signal, _onUpdate, ctx) {
      const { serverId, name, args } = raw as { serverId: string; name: string; args?: Record<string, unknown> };
      return visibleResult(await request(lease, scoped(ctx), { operation: "call", serverId, name, args }, signal));
    },
  });
}
