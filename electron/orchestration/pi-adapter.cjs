"use strict";

const { TOOL: RESULT_TOOL, ledgerEntry, settleEntry } = require("./task-result.cjs");

const UI_REQUESTS = new Set(["confirm", "input", "select", "editor"]);
// r3-missions: the live output tail keeps the latest text the worker streamed,
// its tool starts and the owner's messages (bounded); messages steer the run.
const TAIL_CHARS = 6_000;
const MESSAGE_CHARS = 2_000;
const textOf = (content) => typeof content === "string" ? content
  : Array.isArray(content) ? content.map((part) => typeof part?.text === "string" ? part.text : "").join("") : "";
const ID = /^[a-z\d][a-z\d._-]{0,127}$/i;

// The host binds `open` to an isolated, authorized Pi RPC child for task.cwd.
// It starts only the transport and exposes { pid, command, onEvent, stop }.
// `onEvent` forwards Pi events and a worker_exit event on transport failure.
function createPiTaskAdapter({ open, beforePrompt }) {
  function validate(payload) {
    if (typeof payload?.text !== "string" || !payload.text.trim() || Buffer.byteLength(payload.text, "utf8") > 128 * 1024
      || payload.text.trimStart().startsWith("/")) throw new Error("A Pi task needs bounded text, not a slash command");
    if (payload.sessionId !== undefined && (typeof payload.sessionId !== "string" || !ID.test(payload.sessionId))) {
      throw new Error("Invalid expected Pi session");
    }
    return { text: payload.text, ...(payload.sessionId ? { sessionId: payload.sessionId } : {}) };
  }

  async function prepare(task, { signal }) {
    const payload = validate(task.payload);
    signal.throwIfAborted();
    const transport = await open(task, { signal });
    let stopping;
    let runActive = false;
    const waiting = new Set();
    let state;
    const live = { text: "", activeTool: undefined, updatedAt: 0, prompts: 0, pending: [] };
    const append = (value) => {
      live.text = (live.text + value).slice(-TAIL_CHARS);
      live.updatedAt = Date.now();
    };

    function stop() {
      stopping ??= (async () => {
        try {
          if (runActive) {
            for (const id of waiting) await transport.reply?.({ id, cancelled: true });
            await transport.command({ type: "clear_queue" }, 4_000);
            await transport.command({ type: "abort" }, 5_000);
          }
        } catch {
          // A closed or stalled RPC channel still needs transport termination.
        } finally {
          await transport.stop();
        }
      })();
      return stopping;
    }

    try {
      if (!Number.isSafeInteger(transport.pid) || transport.pid <= 0 || typeof transport.command !== "function"
        || typeof transport.onEvent !== "function" || typeof transport.stop !== "function") throw new Error("Invalid Pi task transport");
      state = await transport.command({ type: "get_state" }, 15_000);
      if (!state?.sessionId || (payload.sessionId && payload.sessionId !== state.sessionId) || state.isStreaming || state.isCompacting) {
        throw new Error("Pi task opened an unexpected or busy session");
      }
      signal.throwIfAborted();
    } catch (error) {
      await transport.stop?.();
      throw error;
    }

    return {
      pid: transport.pid,
      async run({ signal, report, launch = (send) => send() }) {
        signal.throwIfAborted();
        if (beforePrompt) await beforePrompt(task, { signal });
        signal.throwIfAborted();
        if (!state.model) return { state: "failed", reason: "model-unavailable" };
        const terminal = Promise.withResolvers();
        const tools = new Map();
        // Host-observed evidence: every tool call Pi actually executed for this
        // task, and the structured result its finish_task call returned.
        const ledger = new Map();
        let finished;
        const settle = (outcome) => terminal.resolve({ ...outcome, ledger: [...ledger.values()], ...(finished ? { report: finished } : {}) });
        let lastReason;
        let entered = false;
        const unsubscribe = transport.onEvent((event) => {
          try {
            switch (event?.type) {
              case "agent_start":
                entered = true;
                lastReason = undefined;
                // The model and reasoning level are the ones Pi reported after
                // loading this worker, so the run log records the actual role.
                report({ kind: "started", sessionId: state.sessionId, workerPid: transport.pid, role: task.payload?.role,
                  model: { provider: state.model.provider, modelId: state.model.id, thinkingLevel: state.thinkingLevel },
                  ...(transport.policy ? { policy: transport.policy } : {}) });
                break;
              case "message_start":
                // The receipt that Pi accepted this exact prompt text (artifact revisions).
                if (event.message?.role === "user") report({ kind: "prompted", sessionId: state.sessionId,
                  event: { type: "message_start", message: { role: "user", content: event.message.content } } });
                if (event.message?.role === "user" && live.prompts++ > 0) {
                  // An owner message reached the worker's conversation.
                  const received = textOf(event.message.content);
                  live.pending = live.pending.filter((item) => item !== received);
                  append("\n\u00bb " + received.slice(0, 400) + "\n");
                }
                if (event.message?.role === "assistant" && live.text && !live.text.endsWith("\n")) append("\n");
                break;
              case "message_update":
                if (event.assistantMessageEvent?.type === "text_delta" && typeof event.assistantMessageEvent.delta === "string") {
                  append(event.assistantMessageEvent.delta);
                }
                break;
              case "message_end":
                if (event.message?.role === "assistant") {
                  lastReason = event.message.stopReason;
                  report({ kind: "turn", usage: { input: event.message.usage?.input, output: event.message.usage?.output } });
                }
                break;
              case "tool_execution_start": {
                tools.set(event.toolCallId, event.toolName);
                append((live.text.endsWith("\n") || !live.text ? "" : "\n") + "\u203a " + String(event.toolName).slice(0, 64) + "\n");
                live.activeTool = event.toolName;
                const entry = ledger.size < 400 && ledgerEntry({ id: event.toolCallId, name: event.toolName, args: event.args, startedAt: Date.now() });
                if (entry) ledger.set(entry.id, entry);
                report({ kind: "tool", activeTool: event.toolName, toolStarted: true });
                break;
              }
              case "tool_execution_end":
                tools.delete(event.toolCallId);
                if (ledger.has(event.toolCallId)) {
                  ledger.set(event.toolCallId, settleEntry(ledger.get(event.toolCallId), { result: event.result, isError: event.isError, endedAt: Date.now() }));
                }
                if (event.toolName === RESULT_TOOL && !event.isError && event.result?.details?.result) finished = event.result.details.result;
                report({ kind: "tool", activeTool: [...tools.values()].at(-1) });
                break;
              case "extension_ui_request":
                if (UI_REQUESTS.has(event.method) && typeof event.id === "string") {
                  waiting.add(event.id);
                  report({ kind: "awaiting_input", request: event });
                }
                break;
              case "agent_settled":
                runActive = false;
                settle(signal.aborted || lastReason === "aborted" ? { state: "cancelled" }
                  : entered && lastReason === "stop" ? { state: "completed" } : { state: "failed", reason: "no-final-response" });
                break;
              case "worker_exit":
                runActive = false;
                settle({ state: signal.aborted ? "cancelled" : "failed", reason: "pi-exited" });
                break;
            }
          } catch (error) {
            terminal.reject(error);
          }
        });
        terminal.promise.catch(() => undefined);
        const abort = () => { void stop().then(() => terminal.resolve({ state: "cancelled" }), terminal.reject); };
        signal.addEventListener("abort", abort, { once: true });
        try {
          signal.throwIfAborted();
          runActive = true;
          await launch(() => transport.command({ type: "prompt", message: payload.text }, 120_000));
          if (!entered && !(await transport.command({ type: "get_state" }, 15_000))?.isStreaming) {
            // A success acknowledgement can represent a handled input hook
            // instead of a model run. An actual terminal event is required.
            terminal.resolve({ state: "failed", reason: "no-observed-start" });
          }
          return await terminal.promise;
        } finally {
          signal.removeEventListener("abort", abort);
          unsubscribe();
        }
      },
      /** The bounded live output tail of the current run. */
      tail() {
        return { text: live.text, ...(live.activeTool ? { activeTool: live.activeTool } : {}), updatedAt: live.updatedAt,
          pending: live.pending.length, running: runActive && !stopping };
      },
      /** An owner message for the running worker; Pi delivers it at its next turn boundary. */
      async message(text) {
        if (typeof text !== "string" || !text.trim() || text.length > MESSAGE_CHARS || text.includes("\0")) throw new Error("Invalid Mission message");
        if (!runActive || stopping) throw new Error("The Mission worker is not running");
        await transport.command({ type: "steer", message: text.trim() }, 15_000);
        live.pending.push(text.trim());
        return { queued: true };
      },
      async reply(response) {
        if (!waiting.has(response.id) || typeof transport.reply !== "function") throw new Error("Pi approval is unavailable");
        await transport.reply(response);
        waiting.delete(response.id);
      },
      stop,
    };
  }

  return { validate, prepare };
}

module.exports = { createPiTaskAdapter };
