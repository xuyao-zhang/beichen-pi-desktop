"use strict";

// Loopback OpenAI-compatible chat completions fixture for desktop and RPC
// evidence. It never forwards a request anywhere: every response is scripted by
// the caller, and every request body, arrival time and stream close is recorded
// so tests can count exactly how many packets reached the provider boundary.
//
// A script is { steps, hold, until, after, finish, usage, delay, status }:
// - steps: [{ delay, reasoning, text, tool: { id, name, arguments } }] streamed in order.
// - hold: keep streaming reasoning until the client closes the response (Stop evidence).
// - until: a promise; reasoning ticks continue until it settles, then `after` steps finish normally.
// - status: reply with that HTTP status and a JSON error instead of a stream.

const http = require("node:http");

function textOf(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((part) => typeof part?.text === "string" ? part.text : "").join("");
}

function isEphemeralZone2(message) {
  return message?.role === "user" && textOf(message.content).trimStart().startsWith('<beichen_ephemeral_context zone="2">');
}

function lastUserText(body) {
  const messages = Array.isArray(body?.messages) ? body.messages : [];
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index]?.role === "user" && !isEphemeralZone2(messages[index])) return textOf(messages[index].content);
  }
  return "";
}

function systemText(body) {
  return (Array.isArray(body?.messages) ? body.messages : [])
    .filter((message) => message?.role === "system" || message?.role === "developer")
    .map((message) => textOf(message.content)).join("\n");
}

function allText(body) {
  return (Array.isArray(body?.messages) ? body.messages : []).map((message) => [
    textOf(message.content),
    typeof message.reasoning_content === "string" ? message.reasoning_content : "",
    ...(Array.isArray(message.tool_calls) ? message.tool_calls.map((call) => call?.function?.arguments ?? "") : []),
  ].join("\n")).join("\n");
}

function trailingToolResults(body) {
  const messages = Array.isArray(body?.messages) ? body.messages : [];
  let index = messages.length - 1;
  while (index >= 0 && isEphemeralZone2(messages[index])) index--;
  const results = [];
  for (; index >= 0 && messages[index]?.role === "tool"; index--) results.unshift(messages[index]);
  return results;
}

function toolResultCount(body) {
  return (Array.isArray(body?.messages) ? body.messages : []).filter((message) => message?.role === "tool").length;
}

const epoch = () => performance.timeOrigin + performance.now();

function createScriptedOpenAI({ plan, model = "fixture-model" }) {
  if (typeof plan !== "function") throw new TypeError("plan(request) is required");
  const requests = [];
  const listeners = new Set();
  let server;

  const notify = () => { for (const listener of [...listeners]) listener(); };

  async function stream(request, response, script) {
    const id = "chatcmpl-fixture-" + request.index;
    const created = Math.floor(Date.now() / 1000);
    const modelName = request.body?.model ?? model;
    const send = (delta, finish = null) => {
      if (request.closedAt || response.destroyed) return false;
      response.write("data: " + JSON.stringify({ id, object: "chat.completion.chunk", created, model: modelName,
        choices: [{ index: 0, delta, finish_reason: finish }] }) + "\n\n");
      request.chunks++;
      if (typeof delta.reasoning_content === "string") request.sentReasoning += delta.reasoning_content;
      if (typeof delta.content === "string") request.sentText += delta.content;
      request.lastChunkAt = epoch();
      return true;
    };
    const pause = (ms) => new Promise((resolve) => {
      if (!ms) return resolve();
      const timer = setTimeout(() => { request.timers.delete(timer); resolve(); }, ms);
      request.timers.add(timer);
    });
    let toolIndex = 0;
    let usedTools = false;
    const play = async (steps) => {
      for (const step of steps) {
        await pause(step.delay ?? script.delay ?? 0);
        if (request.closedAt) return false;
        if (typeof step.reasoning === "string") send({ reasoning_content: step.reasoning });
        if (typeof step.text === "string") send({ content: step.text });
        if (step.tool) {
          usedTools = true;
          const call = step.tool;
          send({ tool_calls: [{ index: toolIndex++, id: call.id, type: "function",
            function: { name: call.name, arguments: typeof call.arguments === "string" ? call.arguments : JSON.stringify(call.arguments ?? {}) } }] });
        }
      }
      return !request.closedAt;
    };
    response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    send({ role: "assistant", content: "" });
    if (!await play(Array.isArray(script.steps) ? script.steps : [])) return;
    if (script.hold || script.until) {
      // Keep producing reasoning until the client closes the stream (Stop) or the
      // caller releases the script. Tests use this to hold a provider response open.
      let released = false;
      script.until?.then(() => { released = true; }, () => { released = true; });
      let tick = 0;
      while (!request.closedAt && !released) {
        await pause(script.holdInterval ?? 40);
        if (released || request.closedAt) break;
        if (!send({ [script.holdField ?? "reasoning_content"]: (script.holdText ?? "Still reasoning about the request ") + (tick++) + ". " })) break;
      }
      if (!released || request.closedAt) return;
      if (!await play(Array.isArray(script.after) ? script.after : [])) return;
    }
    send({}, script.finish ?? (usedTools ? "tool_calls" : "stop"));
    const usage = script.usage ?? { prompt_tokens: 120, completion_tokens: 24 };
    response.write("data: " + JSON.stringify({ id, object: "chat.completion.chunk", created, model: modelName, choices: [],
      usage: { prompt_tokens: usage.prompt_tokens, completion_tokens: usage.completion_tokens,
        total_tokens: usage.prompt_tokens + usage.completion_tokens } }) + "\n\n");
    response.write("data: [DONE]\n\n");
    request.finishedAt = epoch();
    response.end();
  }

  function complete(request, response, script) {
    // Non-streamed bodies (stream: false) receive one chat.completion object.
    const text = (script.steps ?? []).map((step) => step.text ?? "").join("");
    const reasoning = (script.steps ?? []).map((step) => step.reasoning ?? "").join("");
    const usage = script.usage ?? { prompt_tokens: 120, completion_tokens: 24 };
    request.sentText = text;
    request.sentReasoning = reasoning;
    request.finishedAt = epoch();
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
      id: "chatcmpl-fixture-" + request.index, object: "chat.completion", created: Math.floor(Date.now() / 1000),
      model: request.body?.model ?? model,
      choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: text, ...(reasoning ? { reasoning_content: reasoning } : {}) } }],
      usage: { ...usage, total_tokens: usage.prompt_tokens + usage.completion_tokens },
    }));
  }

  async function handle(incoming, response) {
    const chunks = [];
    for await (const chunk of incoming) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString("utf8");
    let body;
    try { body = raw ? JSON.parse(raw) : undefined; } catch { body = undefined; }
    const request = { index: requests.length, method: incoming.method, url: incoming.url, at: epoch(), body, chunks: 0,
      closedAt: 0, finishedAt: 0, lastChunkAt: 0, sentReasoning: "", sentText: "",
      reasoningEffort: body?.reasoning_effort, thinkingBudget: body?.thinking_token_budget,
      maxTokens: body?.max_completion_tokens ?? body?.max_tokens, model: body?.model, stream: body?.stream !== false };
    Object.defineProperty(request, "timers", { value: new Set(), enumerable: false });
    requests.push(request);
    response.on("close", () => {
      if (!request.finishedAt && !request.closedAt) request.closedAt = epoch();
      for (const timer of request.timers) clearTimeout(timer);
      notify();
    });
    notify();
    let script;
    try {
      script = incoming.method === "POST" && /\/chat\/completions$/.test(incoming.url ?? "")
        ? await plan(request, { lastUserText, systemText, allText, trailingToolResults, toolResultCount })
        : { status: 404 };
    } catch (error) {
      script = { status: 500, error: String(error?.stack ?? error) };
    }
    request.label = script?.label;
    if (!script || script.status) {
      request.finishedAt = epoch();
      response.writeHead(script?.status ?? 500, { "content-type": "application/json" })
        .end(JSON.stringify({ error: { message: script?.error ?? "fixture has no scripted response", type: "fixture" } }));
      return;
    }
    if (body?.stream === false) complete(request, response, script);
    else await stream(request, response, script);
    notify();
  }

  return {
    requests,
    get port() { return server?.address()?.port; },
    get baseUrl() { return "http://127.0.0.1:" + server.address().port + "/v1"; },
    start() {
      server = http.createServer((incoming, response) => {
        handle(incoming, response).catch((error) => {
          try { response.destroy(error); } catch {}
        });
      });
      return new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", () => resolve(server.address().port)));
    },
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async close() {
      if (!server) return;
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

module.exports = { createScriptedOpenAI, lastUserText, systemText, allText, trailingToolResults, toolResultCount, textOf, epoch };
