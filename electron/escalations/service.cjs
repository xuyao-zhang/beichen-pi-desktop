"use strict";

const { randomBytes } = require("node:crypto");
const { isInside, pathKey } = require("../workspace/workspace-paths.cjs");
const { createApprovalStore } = require("./store.cjs");
const { createWindowsFileReplacement } = require("./replace.cjs");
const { issue, policyRoots, scopeSnapshot, request, targetSnapshot, readApproved, diagnostic, exactFields,
  localPath, protectedPath } = require("./scope.cjs");

const REQUEST_ID = /^[a-f0-9]{32}$/;
const GRANT_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const MAX_PENDING = 16;
const APPROVE = new Set(["once", "project", "deny"]);

function createEscalationService({ stateDir, helperPath, resolveScope, protectedRoots = [], notify = () => {},
  clock = Date.now, expiryMs = 120_000 }) {
  if (typeof resolveScope !== "function" || !Number.isSafeInteger(expiryMs) || expiryMs < 1 || expiryMs > 900_000) throw issue("authority_required");
  const roots = policyRoots([...protectedRoots, stateDir]);
  const store = createApprovalStore(stateDir);
  const native = createWindowsFileReplacement({ helperPath });
  const requests = new Map();
  const jobs = new Set();
  // Stop fences an actor at once: decisions and new requests are refused and
  // nothing the actor's tool call is waiting for settles until the host calls
  // cancel(actor) after Pi has applied its abort. Settling earlier would let
  // the Agent loop start another model request.
  const fences = new WeakMap();
  let disposed = false;

  function fenced(actor) { return fences.has(actor); }

  function released(actor, signal) {
    const fence = fences.get(actor);
    if (!fence) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => { signal?.removeEventListener("abort", done); resolve(); };
      fence.released.promise.then(done);
      signal?.addEventListener("abort", done, { once: true });
      if (signal?.aborted) done();
    });
  }

  async function getScope(actor) {
    if (disposed || actor == null) throw issue("scope_unavailable");
    const current = await resolveScope(actor);
    const latest = await scopeSnapshot(current, roots);
    if (disposed) throw issue("scope_unavailable");
    return latest;
  }

  function marker(item, state, extra = {}) {
    const { id, action, file, size, expectedSha, proposedSha, proposedSize } = item.public;
    return { id, action, file, size, expectedSha, proposedSha, proposedSize, state, at: clock(), sessionId: item.scope.sessionId, ...extra };
  }

  function publish(item) {
    try { notify(item.actor, item.public); } catch { /* View listeners are independent from durable work. */ }
  }

  function finish(item, state, options = {}, existingEvent) {
    const fence = fences.get(item.actor);
    if (fence) {
      // Held until the Stop settlement; the outcome is recorded then.
      clearTimeout(item.timer);
      if (!item.held) fence.held.add(item);
      item.held = [state, options, existingEvent];
      return;
    }
    item.held = undefined;
    clearTimeout(item.timer);
    item.detach?.();
    requests.delete(item.public.id);
    item.public = Object.freeze({ ...item.public, state });
    try {
      const event = existingEvent ?? marker(item, state, options.reason ? { reason: options.reason } : {});
      if (!existingEvent) store.event(item.scope.projectKey, event);
      item.receipt.resolve({ ...event, ...(options.bytes ? { data: options.bytes.toString("base64") } : {}) });
    } catch (error) { item.receipt.reject(error); }
    publish(item);
  }

  function cancelItem(item) {
    item.controller.abort();
    if (item.public.state === "pending") finish(item, "cancelled");
  }

  function expire(item) {
    if (item.public.state === "pending" && clock() >= item.public.expiresAt) finish(item, "expired");
  }

  async function assertCurrent(item, grant) {
    if (item.controller.signal.aborted) throw issue("cancelled");
    if (fenced(item.actor)) throw issue("stopped");
    const current = await getScope(item.actor);
    if (item.controller.signal.aborted) throw issue("cancelled");
    if (fenced(item.actor)) throw issue("stopped");
    if (current.stamp !== item.scope.stamp) throw issue("scope_changed");
    if (item.input.action === "update" && current.mode === "plan") throw issue("plan_read_only");
    if (grant && store.activeGrant(current.projectKey, item.target, item.input.action)?.id !== grant.id) throw issue("grant_revoked");
    return current;
  }

  function execute(item, authorization, grant) {
    item.public = Object.freeze({ ...item.public, state: "running", authorization });
    clearTimeout(item.timer);
    publish(item);
    const run = (async () => {
      try {
        await assertCurrent(item, grant);
        store.event(item.scope.projectKey, marker(item, "approved", { authorization }));
        const captured = await readApproved(item.scope, item.input, item.target, roots);
        await assertCurrent(item, grant);
        const policy = { remember: authorization === "project", grant, target: item.target };
        const commit = (sha, update) => store.complete(item.scope.projectKey, marker(item, "completed", { authorization, sha }), policy, update);
        if (item.input.action === "read") {
          finish(item, "completed", { bytes: captured.bytes }, commit(captured.sha));
        } else {
          if (captured.sha !== item.input.expectedSha) throw issue("preimage_changed");
          const applied = await native.update({
            id: item.public.id, actorScope: item.scope, request: item.input, target: item.target, store,
            authorize: () => assertCurrent(item, grant),
            commit: (proof) => commit(item.input.expectedAfter, proof),
          });
          finish(item, "completed", {}, applied);
        }
      } catch (error) {
        const code = diagnostic(error);
        const state = code === "escalation_recovery_required" ? "recovery-required" :
          item.controller.signal.aborted || code === "escalation_stopped" ? "cancelled" : "failed";
        finish(item, state, { reason: code });
      }
    })();
    jobs.add(run);
    void run.finally(() => jobs.delete(run));
  }

  // A request that arrives while Stop is fenced is answered only after the
  // settlement, so its tool call cannot resolve before Pi's abort.
  async function refuseWhileFenced(actor, signal) {
    if (!fenced(actor)) return;
    await released(actor, signal);
    throw issue("cancelled");
  }

  async function propose(actor, input, { signal } = {}) {
    await refuseWhileFenced(actor, signal);
    if (requests.size >= MAX_PENDING) throw issue("queue_full");
    signal?.throwIfAborted();
    const selected = await getScope(actor);
    const normalized = request(input);
    if (normalized.action === "update" && selected.mode === "plan") throw issue("plan_read_only");
    if (normalized.action === "update" && (process.platform !== "win32" || process.arch !== "x64" || typeof helperPath !== "string")) {
      throw issue("update_unavailable");
    }
    const target = await targetSnapshot(selected, normalized, roots);
    if ((await getScope(actor)).stamp !== selected.stamp) throw issue("scope_changed");
    await refuseWhileFenced(actor, signal);
    signal?.throwIfAborted();
    if (requests.size >= MAX_PENDING) throw issue("queue_full");
    const id = randomBytes(16).toString("hex");
    const expiresAt = clock() + expiryMs;
    const publicRequest = Object.freeze({ id, action: normalized.action, file: target.file, state: "pending", expiresAt, size: target.size,
      ...(normalized.action === "update" ? { expectedSha: normalized.expectedSha, proposedSha: normalized.expectedAfter,
        proposedSize: normalized.bytes.length } : {}) });
    const receipt = Promise.withResolvers();
    receipt.promise.catch(() => {});
    const item = { actor, scope: selected, input: normalized, target, public: publicRequest, receipt, controller: new AbortController() };
    const onAbort = () => cancelItem(item);
    store.event(selected.projectKey, marker(item, "requested"));
    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
      item.detach = () => signal.removeEventListener("abort", onAbort);
    }
    requests.set(id, item);
    const auto = selected.mode !== "manual" && store.activeGrant(selected.projectKey, target, normalized.action);
    if (auto) execute(item, "saved-project", auto);
    else {
      item.timer = setTimeout(() => expire(item), expiryMs + 5);
      item.timer.unref();
      publish(item);
    }
    if (signal?.aborted) onAbort();
    return { request: item.public, result: receipt.promise };
  }

  async function decide(actor, input) {
    const { id, decision } = exactFields(input, ["id", "decision"]);
    if (typeof id !== "string" || !REQUEST_ID.test(id) || !APPROVE.has(decision)) throw issue("request_invalid");
    const item = requests.get(id);
    if (!item || item.actor !== actor || item.public.state !== "pending") throw issue("approval_unavailable");
    // A click that lands after Stop never authorizes anything; the card is
    // settled as cancelled once Pi has applied the abort.
    if (fenced(actor)) throw issue("stopped");
    expire(item);
    if (!requests.has(id)) throw issue("approval_expired");
    await assertCurrent(item);
    expire(item);
    if (requests.get(id) !== item || item.public.state !== "pending") throw issue("approval_unavailable");
    if (fenced(actor)) throw issue("stopped");
    if (decision === "deny") finish(item, "denied");
    else execute(item, decision);
    return item.public;
  }

  // A project root the app refuses to edit outside of (the home folder, a system folder) can never hold an
  // outside-folder approval. That is a normal state at first start, so the view is empty rather than an error.
  async function list(actor) {
    let scope;
    try { scope = await getScope(actor); }
    catch (error) {
      if (!disposed && actor != null && ["escalation_path_protected", "escalation_path_unavailable", "escalation_path_invalid"].includes(diagnostic(error))) {
        return { pending: [], grants: [], audit: [], recovery: [], updateAvailable: false, stopping: false };
      }
      throw error;
    }
    for (const item of requests.values()) if (item.actor === actor) expire(item);
    const updateAvailable = scope.mode !== "plan" && await native.available();
    if ((await getScope(actor)).stamp !== scope.stamp) throw issue("scope_changed");
    return {
      pending: [...requests.values()].filter((item) => item.actor === actor && item.scope.stamp === scope.stamp).map((item) => item.public),
      grants: store.grants(scope.projectKey), audit: store.audit(scope.projectKey),
      recovery: store.receipts(scope.projectKey).filter(({ id, ownerPid }) => !requests.has(id) &&
        (ownerPid === process.pid || !pidAlive(ownerPid))).map(({ id, state, target }) => ({ id, state, file: target.file })),
      updateAvailable,
      // True between a Stop request and Pi's abort: decisions are refused.
      stopping: fenced(actor),
    };
  }

  async function revoke(actor, input) {
    const { id } = exactFields(input, ["id"]);
    if (typeof id !== "string" || !GRANT_ID.test(id)) throw issue("request_invalid");
    const scope = await getScope(actor);
    return store.revoke(scope.projectKey, id, clock());
  }

  async function recover(actor, input) {
    const { id } = exactFields(input, ["id"]);
    if (typeof id !== "string" || !REQUEST_ID.test(id)) throw issue("request_invalid");
    const scope = await getScope(actor);
    if (scope.mode === "plan") throw issue("plan_read_only");
    const receipt = store.receipts(scope.projectKey).find((entry) => entry.id === id);
    if (!receipt || requests.has(id) || (receipt.ownerPid !== process.pid && pidAlive(receipt.ownerPid))) throw issue("recovery_unavailable");
    const file = localPath(receipt.target.file);
    protectedPath(file, roots);
    if (pathKey(scope.workspaceRoot) === pathKey(file) || isInside(scope.workspaceRoot, file) ||
        (await getScope(actor)).stamp !== scope.stamp) throw issue("scope_changed");
    await native.settle(receipt, receipt.state === "committed");
    store.finishUpdate(receipt.target.capabilityKey, id);
    store.event(scope.projectKey, { id, file, action: "update", state: "recovered", at: clock(), sessionId: scope.sessionId });
    return true;
  }

  // Stop request: refuse decisions and new requests for this actor without
  // settling anything. Returns false when the actor was already fenced.
  function fence(actor) {
    if (disposed || actor == null || fences.has(actor)) return false;
    fences.set(actor, { released: Promise.withResolvers(), held: new Set() });
    return true;
  }

  // Ends the fence after Pi has applied its abort: held outcomes are recorded
  // first, then every pending request of the actor is cancelled by the caller.
  function unfence(actor) {
    const fence = fences.get(actor);
    if (!fence) return;
    fences.delete(actor);
    for (const item of fence.held) finish(item, ...item.held);
    fence.released.resolve();
  }

  return {
    propose, decide, list, revoke, recover, fence, fenced, released,
    cancel(actor, id) {
      if (id === undefined) unfence(actor);
      for (const item of requests.values()) if (item.actor === actor && (id === undefined || item.public.id === id)) cancelItem(item);
    },
    async dispose() {
      disposed = true;
      for (const item of requests.values()) unfence(item.actor);
      for (const item of requests.values()) cancelItem(item);
      await Promise.allSettled(jobs);
    },
  };
}

function pidAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) return true;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code !== "ESRCH"; }
}

module.exports = { createEscalationService };
