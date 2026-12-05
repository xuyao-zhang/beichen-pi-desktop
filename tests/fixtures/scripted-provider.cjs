"use strict";

// A loopback OpenAI-compatible chat completions fixture for offline Pi workers.
// It never forwards anything: each request is answered from a script chosen by
// a [[script:name]] marker in the first user message, and every request is
// recorded so a test can prove what each worker actually sent.

const http = require("node:http");

const ROLE_MARKERS = [
  ["planner", "Produce a practical implementation plan"],
  ["executor", "apply validated file changes"],
  ["reviewer", "Review the managed checkout against the request"],
];

function textOf(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((part) => typeof part?.text === "string" ? part.text : "").join("");
  return "";
}

function isEphemeralZone2(message) {
  return message?.role === "user" && textOf(message.content).trimStart().startsWith('<beichen_ephemeral_context zone="2">');
}

function inspect(body) {
  const messages = Array.isArray(body?.messages) ? body.messages : [];
  const system = messages.filter((message) => message.role === "system" || message.role === "developer").map((message) => textOf(message.content)).join("\n");
  const users = messages.filter((message) => message.role === "user" && !isEphemeralZone2(message)).map((message) => textOf(message.content));
  const marker = /\[\[script:([a-z0-9-]+)(?::([a-z0-9-]+))?\]\]/i.exec(users.join("\n"));
  const toolResults = messages.filter((message) => message.role === "tool").map((message) => ({ id: message.tool_call_id, text: textOf(message.content) }));
  // Multi-turn sessions: the latest user message (ignoring ephemeral Zone 2 context envelopes) and the replies since it.
  const lastUserIndex = messages.findLastIndex((message) => message.role === "user" && !isEphemeralZone2(message));
  const latest = /\[\[script:([a-z0-9-]+)\]\]/i.exec(users.at(-1) ?? "");
  return {
    lastUser: users.at(-1) ?? "",
    lastScript: latest?.[1],
    stepInTurn: lastUserIndex < 0 ? 0 : messages.slice(lastUserIndex + 1).filter((message) => message.role === "assistant").length,
    model: body?.model,
    reasoningEffort: body?.reasoning_effort,
    role: ROLE_MARKERS.find(([, text]) => system.includes(text))?.[0],
    script: marker?.[1],
    variant: marker?.[2],
    turn: messages.filter((message) => message.role === "assistant").length,
    tools: Array.isArray(body?.tools) ? body.tools.map((tool) => tool?.function?.name).filter(Boolean).sort() : [],
    system,
    firstUser: users[0] ?? "",
    toolResults,
    lastToolResult: toolResults.at(-1)?.text,
  };
}

function chunk(model, delta, finish = null, extra = {}) {
  return { id: "fixture-" + model, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model,
    choices: [{ index: 0, delta, finish_reason: finish }], ...extra };
}

async function writeStream(response, model, step, signal) {
  response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "close" });
  const send = (value) => response.write("data: " + JSON.stringify(value) + "\n\n");
  send(chunk(model, { role: "assistant" }));
  if (step.reasoning) send(chunk(model, { reasoning_content: step.reasoning }));
  if (step.text) {
    for (const piece of step.text.match(/[\s\S]{1,48}/g) ?? []) {
      if (signal.aborted) return;
      send(chunk(model, { content: piece }));
    }
  }
  const calls = step.tools ?? (step.tool ? [step.tool] : []);
  calls.forEach((call, index) => {
    send(chunk(model, { tool_calls: [{ index, id: call.id ?? `call_${Date.now().toString(36)}_${index}`, type: "function",
      function: { name: call.name, arguments: JSON.stringify(call.arguments ?? {}) } }] }));
  });
  send(chunk(model, {}, calls.length ? "tool_calls" : "stop"));
  send({ id: "fixture-" + model, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model, choices: [],
    usage: { prompt_tokens: step.promptTokens ?? 1200, completion_tokens: step.completionTokens ?? 48 } });
  response.end("data: [DONE]\n\n");
}

/**
 * scripts: { [name]: (request) => step | Promise<step> }
 * step: { delay?, text?, reasoning?, tool?: { name, arguments }, tools?, status?, error? }
 */
async function startScriptedProvider({ scripts, defaultScript, onRequest } = {}) {
  const requests = [];
  const rejected = [];
  const sockets = new Set();
  const server = http.createServer((request, response) => {
    const chunks = [];
    request.on("data", (data) => chunks.push(data));
    request.on("end", async () => {
      const at = Date.now();
      if (request.method !== "POST" || !/\/chat\/completions$/.test(request.url ?? "")) {
        rejected.push({ at, method: request.method, url: request.url });
        response.writeHead(404, { "x-should-retry": "false" }).end();
        return;
      }
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { body = undefined; }
      const info = inspect(body);
      const record = { at, ...info };
      requests.push(record);
      const controller = new AbortController();
      response.once("close", () => controller.abort());
      try {
        const script = scripts?.[info.script ?? defaultScript] ?? scripts?.[defaultScript];
        const step = script ? await script(info, record) : { text: "Fixture reply." };
        onRequest?.(record, step);
        record.step = step.tool?.name ?? step.tools?.map((call) => call.name).join(",") ?? (step.status ? "http-" + step.status : "text");
        if (step.delay) await new Promise((resolve) => setTimeout(resolve, step.delay));
        if (controller.signal.aborted) { record.aborted = true; return; }
        if (step.status) {
          response.writeHead(step.status, { "content-type": "application/json", "x-should-retry": "false" });
          response.end(JSON.stringify({ error: { message: step.error ?? "Scripted fixture failure", type: "fixture_error" } }));
          return;
        }
        await writeStream(response, info.model ?? "fixture", step, controller.signal);
        record.respondedAt = Date.now();
      } catch (error) {
        record.error = String(error?.message ?? error);
        if (!response.headersSent) response.writeHead(500, { "x-should-retry": "false" });
        response.end();
      }
    });
  });
  server.on("connection", (socket) => { sockets.add(socket); socket.once("close", () => sockets.delete(socket)); });
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}/v1`,
    requests,
    rejected,
    close: () => new Promise((resolve) => {
      for (const socket of sockets) socket.destroy();
      server.close(() => resolve());
    }),
  };
}

module.exports = { startScriptedProvider, inspectRequest: inspect };
