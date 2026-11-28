"use strict";

const { randomBytes, randomUUID, timingSafeEqual } = require("node:crypto");
const fs = require("node:fs/promises");
const { realpathSync } = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { normalizedScope, sameScope, scopeKey, object, identifier, question, answers, todos, grill, problem,
  REQ_LIMIT, RES_LIMIT, TOKEN, MAX_PENDING, CANCEL_CAUSES } = require("./contract.cjs");
const { createOperatorStore } = require("./store.cjs");

function alive(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code !== "ESRCH"; }
}

function packetResult({ id, status, responses, cause }) {
  return { id, status, ...(responses ? { responses } : {}), ...(cause ? { cause } : {}) };
}

function canonicalCwd(value) {
  try { return realpathSync.native(value); } catch { return undefined; }
}

// The host scope uses the canonical checkout root, while Pi reports the directory it was spawned in. A junction,
// subst drive or mapped path names the same checkout, so compare the claim's canonical path as well.
function matchClaim(scope, claim) {
  if (sameScope(scope, { ...claim, taskId: scope.taskId })) return true;
  const canonical = canonicalCwd(claim.cwd);
  return Boolean(canonical) && sameScope(scope, { ...claim, cwd: canonical, taskId: scope.taskId });
}

function createOperatorBroker({ stateDir, notify = () => {}, clock = Date.now } = {}) {
  if (typeof stateDir !== "string" || !path.isAbsolute(stateDir)) throw problem("operator_storage_invalid");
  const id = randomBytes(16).toString("hex");
  const endpoint = process.platform === "win32" ? `\\\\.\\pipe\\beichen-operator-${id}` : path.join(os.tmpdir(), `beichen-operator-${id}.sock`);
  const store = createOperatorStore(stateDir);
  const bindings = new Map();
  const pending = new Map();
  const sockets = new Set();
  const inFlight = new Set();
  const stopped = new Map();
  let authorizing = 0;
  let stopGeneration = 0;
  let started;
  let closing;
  let active = false;

  function emit(event) {
    try { notify(event); } catch { /* The caller can reopen its durable operator view. */ }
  }

  function finish(entry, patch) {
    if (pending.get(entry.question.id) !== entry) return undefined;
    let observed;
    try {
      observed = store.finish(entry.scope, entry.question.id, entry.binding.id, { ...patch, finishedAt: clock() });
    } catch (error) {
      pending.delete(entry.question.id);
      clearTimeout(entry.timeout);
      entry.done.reject(error);
      throw error;
    }
    pending.delete(entry.question.id);
    clearTimeout(entry.timeout);
    if (!observed) {
      entry.done.reject(problem("operator_question_closed"));
      return undefined;
    }
    entry.done.resolve(packetResult(observed));
    emit({ type: "question-closed", id: observed.id, status: observed.status, scope: entry.scope });
    return observed;
  }

  function cancel(entry, cause) {
    return finish(entry, { status: cause === "timeout" ? "timed_out" : "cancelled", cause });
  }

  function cancelBinding(binding, cause) {
    binding.epoch++;
    binding.fenced = undefined;
    let released = 0;
    for (const entry of pending.values()) {
      if (entry.binding === binding && cancel(entry, cause)) released++;
    }
    return released;
  }

  function cancelScope(scope, cause = "stop") {
    const observed = normalizedScope(scope);
    if (!CANCEL_CAUSES.has(cause)) throw problem("operator_cancel_invalid");
    if (authorizing) stopped.set(scopeKey(observed), ++stopGeneration);
    let count = 0;
    for (const entry of pending.values()) if (sameScope(observed, entry.scope) && cancel(entry, cause)) count++;
    return count;
  }

  async function authenticate(binding, claim, signal, apply) {
    const generation = binding.epoch;
    const authorization = stopGeneration;
    authorizing++;
    let timer;
    let aborted;
    try {
      let scope;
      const unavailable = new Promise((_, reject) => {
        aborted = () => reject(problem("operator_scope_unavailable"));
        timer = setTimeout(aborted, 4_000);
        timer.unref();
        signal?.addEventListener("abort", aborted, { once: true });
        if (signal?.aborted) aborted();
      });
      try { scope = normalizedScope(await Promise.race([Promise.resolve().then(binding.resolveScope), unavailable])); }
      catch { throw problem("operator_scope_unavailable"); }
      if (signal?.aborted || closing || binding.fenced || !bindings.has(binding.auth) || binding.epoch !== generation || !matchClaim(scope, claim) ||
        (stopped.get(scopeKey(scope)) ?? 0) > authorization) {
        throw problem("operator_scope_unavailable");
      }
      if (binding.scope && !sameScope(scope, binding.scope)) cancelBinding(binding, "scope-changed");
      binding.scope = scope;
      return apply(scope);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", aborted);
      if (--authorizing === 0) stopped.clear();
    }
  }

  function bind({ resolveScope } = {}) {
    if (!active || closing || typeof resolveScope !== "function") throw problem("operator_unavailable");
    const auth = randomBytes(32).toString("hex");
    const binding = { id: randomUUID(), auth, resolveScope, epoch: 0, scope: undefined, fenced: undefined };
    bindings.set(auth, binding);
    return Object.freeze({
      environment: Object.freeze({ BEICHEN_OPERATOR_SOCKET: endpoint, BEICHEN_OPERATOR_AUTH: auth }),
      // Stop: reject concurrent and new requests while leaving open questions to end through Pi's own abort.
      fence(cause = "stop") {
        if (!CANCEL_CAUSES.has(cause)) throw problem("operator_cancel_invalid");
        if (!bindings.has(auth)) return false;
        binding.epoch++;
        binding.fenced = cause;
        return true;
      },
      cancel(cause = "stop") {
        if (!CANCEL_CAUSES.has(cause)) throw problem("operator_cancel_invalid");
        if (bindings.has(auth)) return cancelBinding(binding, cause);
        return 0;
      },
      dispose() {
        if (bindings.delete(auth)) cancelBinding(binding, "closed");
      },
    });
  }

  function beginQuestion(binding, observed, input, source, signal) {
    if (pending.size >= MAX_PENDING) throw problem("operator_capacity");
    if (signal.aborted) throw problem("operator_request_closed");
    const { existing, pending: proposed } = store.begin(observed, input, source, binding.id, clock(), (id) => pending.has(id));
    if (existing) return packetResult(existing);
    const done = Promise.withResolvers();
    const entry = { scope: observed, binding, question: proposed, done };
    const close = () => { try { cancel(entry, binding.fenced ?? "disconnect"); } catch { /* The saved receipt can be reconciled after restart. */ } };
    entry.timeout = setTimeout(() => { try { cancel(entry, "timeout"); } catch { /* The requester already received the storage error. */ } }, input.timeoutSeconds * 1_000);
    entry.timeout.unref();
    signal.addEventListener("abort", close, { once: true });
    pending.set(proposed.id, entry);
    emit({ type: "question-open", id: proposed.id, scope: observed });
    return done.promise.finally(() => signal.removeEventListener("abort", close));
  }

  async function dispatch(raw, signal) {
    const { auth, action, scope: claim, input } = object(raw, ["auth", "action", "scope", "input"]);
    if (typeof auth !== "string" || !TOKEN.test(auth)) throw problem("operator_unauthorized");
    const binding = bindings.get(auth);
    if (!binding || !timingSafeEqual(Buffer.from(auth, "hex"), Buffer.from(binding.auth, "hex"))) throw problem("operator_unauthorized");
    const requested = normalizedScope(object(claim, ["sessionId", "cwd"]));
    return authenticate(binding, requested, signal, (scope) => {
      switch (action) {
        case "ask": return beginQuestion(binding, scope, question(input), "tool", signal);
        case "grill-ask": return beginQuestion(binding, scope, question(input), "grill", signal);
        case "todo": {
          const observed = store.updateTodos(scope, todos(input), clock());
          emit({ type: "checklist", scope });
          return observed;
        }
        case "grill": {
          const observed = store.grillState(scope, grill(input));
          emit({ type: "interview", scope });
          return observed;
        }
        case "grill-status":
          if (input !== undefined) throw problem("operator_invalid");
          return store.grillState(scope);
        default: throw problem("operator_invalid");
      }
    });
  }

  function connection(socket) {
    sockets.add(socket);
    const controller = new AbortController();
    socket.setTimeout(5_000, () => socket.destroy());
    socket.on("error", () => undefined);
    socket.once("close", () => { sockets.delete(socket); controller.abort(); });
    const buffer = Buffer.allocUnsafe(REQ_LIMIT + 1);
    let length = 0;
    const reply = (response) => {
      if (socket.destroyed) return;
      const encoded = JSON.stringify(response) + "\n";
      socket.end(Buffer.byteLength(encoded) > RES_LIMIT ? '{"ok":false,"code":"operator_response_limit"}\n' : encoded);
    };
    function receive(chunk) {
      if (length + chunk.length > REQ_LIMIT) { socket.destroy(); return; }
      chunk.copy(buffer, length);
      length += chunk.length;
      const end = chunk.indexOf(10);
      if (end < 0) return;
      socket.off("data", receive);
      socket.setTimeout(0);
      if (end !== chunk.length - 1) { reply({ ok: false, code: "operator_invalid" }); return; }
      let request;
      try { request = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, length - 1))); }
      catch { reply({ ok: false, code: "operator_invalid" }); return; }
      const operation = dispatch(request, controller.signal).then(
        (result) => reply({ ok: true, data: result }),
        (error) => reply({ ok: false, code: /^operator_[a-z_]{1,45}$/.test(error?.code ?? "") ? error.code : "operator_unavailable" }),
      );
      inFlight.add(operation);
      void operation.finally(() => inFlight.delete(operation));
    }
    socket.on("data", receive);
  }

  const server = net.createServer(connection);
  server.maxConnections = 128;
  server.on("error", () => { active = false; });

  async function start() {
    if (closing) throw problem("operator_unavailable");
    return started ??= (async () => {
      store.recover(clock(), alive);
      await new Promise((resolve, reject) => {
        const fail = (error) => reject(error);
        server.once("error", fail);
        server.listen(endpoint, () => { server.off("error", fail); resolve(); });
      });
      if (process.platform !== "win32") await fs.chmod(endpoint, 0o600);
      active = true;
    })();
  }

  async function changeQuestion(scope, input, response) {
    const observed = normalizedScope(scope);
    const { id, responses } = object(input, response ? ["id", "responses"] : ["id"]);
    const entry = pending.get(identifier(id));
    if (!entry || !sameScope(entry.scope, observed) || entry.binding.fenced) throw problem("operator_question_closed");
    if (entry.question.expiresAt <= clock()) { cancel(entry, "timeout"); throw problem("operator_question_closed"); }
    try {
      return await authenticate(entry.binding, observed, undefined, (current) => {
        if (!sameScope(current, observed) || pending.get(id) !== entry) throw problem("operator_question_closed");
        const result = response ? finish(entry, { status: "answered", responses: answers(responses, entry.question.questions) }) : cancel(entry, "operator");
        if (!result) throw problem("operator_question_closed");
        return result;
      });
    } catch (error) {
      if (error.code !== "operator_scope_unavailable") throw error;
      // A Stop in progress settles the question once Pi has aborted; answering now must not release the tool call.
      if (entry.binding.fenced) throw problem("operator_question_closed");
      cancel(entry, "scope-changed");
      throw problem("operator_question_closed");
    }
  }

  function dispose() {
    return closing ??= (async () => {
      active = false;
      if (started) await started.catch(() => undefined);
      for (const entry of pending.values()) {
        try { cancel(entry, "closed"); } catch { /* Startup reconciliation retains interrupted ownership. */ }
      }
      for (const socket of sockets) socket.destroy();
      bindings.clear();
      await new Promise((resolve) => server.close(resolve));
      await Promise.allSettled(inFlight);
    })();
  }

  return Object.freeze({ start, bind, view: (scope) => store.view(normalizedScope(scope), (id) => pending.has(id)), cancelScope,
    answer: (scope, input) => changeQuestion(scope, input, true), cancel: (scope, input) => changeQuestion(scope, input, false), dispose });
}

module.exports = { createOperatorBroker };
