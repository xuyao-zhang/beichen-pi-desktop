"use strict";

// browser_check: the main Agent opens an approved local page in the isolated
// verifier browser, runs a few bounded actions that name controls by their
// visible label, and gets back bounded evidence: the verdict, each step,
// console errors, failed requests and the screenshot IDs. The page's origin
// must be a loopback address the person approved for this session; without a
// URL the project's local dev server (discovery) is used. Every request is
// bound again to the backend's actual Pi session and folder, and closing the
// tool's connection (tool abort, Stop, process exit) cancels the run.

const fs = require("node:fs/promises");
const { pathKey } = require("../workspace/workspace-paths.cjs");
const { startToolEndpoint } = require("../orchestration/delegate-endpoint.cjs");
const { KEYS } = require("./policy.cjs");

const TOOL = "browser_check";
const MAX_ACTIONS = 16;
const MAX_LABEL = 120;
const TYPES = new Set(["navigate", "click", "fill", "select", "key", "expect", "wait", "viewport", "screenshot", "snapshot"]);
// Plan mode is read-only: the page may be opened, read and captured, never operated.
const INTERACTIONS = new Set(["click", "fill", "select", "key"]);

function issue(code) { return Object.assign(new Error(code), { code }); }

function text(value, max, allowEmpty = false) {
  if (typeof value !== "string" || value.length > max || value.includes("\0") || (!allowEmpty && !value.trim())) throw issue("browser_check_invalid");
  return value;
}

function exact(value, keys) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some((key) => !keys.includes(key))) throw issue("browser_check_invalid");
  return value;
}

function checkAction(raw) {
  if (!TYPES.has(raw?.type)) throw issue("browser_check_invalid");
  switch (raw.type) {
    case "navigate": exact(raw, ["type", "path"]); return { type: "navigate", path: text(raw.path, 640) };
    case "click": exact(raw, ["type", "label", "role"]); return { type: "click", label: text(raw.label, MAX_LABEL), ...(raw.role ? { role: text(raw.role, 20) } : {}) };
    case "fill": exact(raw, ["type", "label", "text"]); return { type: "fill", label: text(raw.label, MAX_LABEL), text: text(raw.text, 240, true) };
    case "select": exact(raw, ["type", "label", "option"]); return { type: "select", label: text(raw.label, MAX_LABEL), option: text(raw.option, MAX_LABEL) };
    case "key":
      exact(raw, ["type", "key", "label"]);
      if (typeof raw.key !== "string" || !Object.hasOwn(KEYS, raw.key)) throw issue("browser_check_invalid");
      return { type: "key", key: raw.key, ...(raw.label ? { label: text(raw.label, MAX_LABEL) } : {}) };
    case "expect": exact(raw, ["type", "text"]); return { type: "expect", text: text(raw.text, MAX_LABEL) };
    case "wait": {
      exact(raw, ["type", "text", "timeoutMs"]);
      const timeoutMs = raw.timeoutMs ?? 2000;
      if (!Number.isInteger(timeoutMs) || timeoutMs < 50 || timeoutMs > 3000) throw issue("browser_check_invalid");
      return { type: "wait", text: text(raw.text, MAX_LABEL), timeoutMs };
    }
    case "viewport":
      exact(raw, ["type", "width", "height", "mobile"]);
      return { type: "viewport", width: raw.width, height: raw.height, ...(raw.mobile !== undefined ? { mobile: raw.mobile } : {}) };
    default: exact(raw, ["type"]); return { type: raw.type };
  }
}

function checkRequest(input) {
  exact(input, ["url", "actions", "viewport"]);
  const actions = input.actions ?? [];
  if (!Array.isArray(actions) || actions.length > MAX_ACTIONS) throw issue("browser_check_invalid");
  return { ...(input.url !== undefined ? { url: text(input.url, 2048) } : {}), actions: actions.map(checkAction),
    ...(input.viewport !== undefined ? { viewport: exact(input.viewport, ["width", "height", "mobile"]) } : {}) };
}

const same = (left, right) => left.trim().toLowerCase() === right.trim().toLowerCase();
const cut = (value, max) => typeof value === "string" && value.length > max ? value.slice(0, max - 1) + "…" : value;

function stepView(step) {
  return { index: step.index, type: step.type, passed: step.passed, path: step.path, ...(step.failure ? { failure: step.failure } : {}),
    ...(step.label ? { label: cut(step.label, MAX_LABEL) } : {}),
    ...(step.errors ? { errors: { console: step.errors.console, network: step.errors.network } } : {}),
    ...(step.screenshot ? { screenshot: step.screenshot.id } : {}) };
}

/** The bounded tool result: never page snapshots beyond labels, never inputs. */
function boundedResult({ report, steps, diagnostics, controls, discovered }) {
  const items = (rows) => rows.slice(0, 8).map((row) => ({ message: cut(row.message, 300), url: row.url, ...(row.status ? { status: row.status } : {}), count: row.count }));
  return {
    verdict: report.result, url: report.origin + report.startPath, recordingId: report.id,
    ...(discovered ? { discovered } : {}),
    steps: steps.slice(0, 40).map(stepView),
    console: { errors: diagnostics?.consoleErrors ?? 0, items: items(diagnostics?.console ?? []) },
    network: { failures: diagnostics?.networkFailures ?? 0, items: items(diagnostics?.network ?? []) },
    blocked: diagnostics?.blocked ?? 0,
    screenshots: steps.filter((step) => step.screenshot).map(({ screenshot }) => ({ id: screenshot.id, width: screenshot.width, height: screenshot.height })),
    page: { controls: (controls ?? []).slice(0, 30).map(({ role, label }) => ({ role, label: cut(label, MAX_LABEL) })) },
  };
}

/**
 * createVerifier({ confirmOrigin, assertScope }) returns the isolated verifier;
 * scopeOf(record, backend) the backend's actual { root, sessionId };
 * isCurrent(record, backend, scope) re-checks that authority;
 * discover(record, scope, signal) lists local dev server candidates;
 * approveOrigin(record, { origin, startPath }, signal) asks the person;
 * readOnly(record) is true in Plan mode, where only observing actions run.
 */
function createBrowserCheck({ extensionPath, createVerifier, scopeOf, isCurrent, discover, approveOrigin, readOnly = () => false }) {
  const approved = new Set();
  const active = new Map();
  let verifier;
  const scopeKey = (scope) => pathKey(scope.root) + "\0" + scope.sessionId + "\0" + (scope.taskId ?? "");
  const runtime = () => verifier ??= createVerifier({
    assertScope: async (scope) => {
      const owner = active.get(scopeKey(scope));
      return Boolean(owner && !owner.signal.aborted && await owner.current());
    },
    confirmOrigin: async ({ scope, origin, startPath }) => {
      const owner = active.get(scopeKey(scope));
      if (!owner || owner.signal.aborted || !await owner.current()) return false;
      // An origin the person approved for this session stays approved for it.
      const grant = scopeKey(scope) + "\0" + origin;
      if (approved.has(grant)) return true;
      const allowed = await approveOrigin(owner.record, { origin, startPath }, owner.signal) === true;
      if (!allowed || owner.signal.aborted || !await owner.current()) return false;
      approved.add(grant);
      return true;
    },
  });

  async function check(record, backend, scope, input, signal) {
    const request = checkRequest(input);
    if (request.actions.some((action) => INTERACTIONS.has(action.type)) && await readOnly(record)) throw issue("browser_check_plan_mode");
    const key = scopeKey(scope);
    if (active.has(key)) throw issue("browser_check_busy");
    const owner = { record, signal, current: () => isCurrent(record, backend, scope) };
    active.set(key, owner);
    let run;
    try {
      let url = request.url;
      let discovered;
      if (!url) {
        const candidates = await discover(record, scope, signal);
        // A server this session started that answered, else the project's declaration (package.json).
        const pick = candidates.find((item) => item.state === "responded") ?? candidates.find((item) => item.state === "declared");
        if (!pick) throw issue("browser_check_no_server");
        url = pick.url;
        discovered = { origin: pick.origin, source: pick.state === "responded" ? "running" : "declared" };
      }
      signal.throwIfAborted();
      const service = runtime();
      let begun;
      try { begun = await service.begin({ scope, url, ...(request.viewport ? { viewport: request.viewport } : {}) }); }
      catch (error) {
        throw issue(/loopback|invalid_path/i.test(error?.message ?? "") ? "browser_check_origin_invalid" :
          error?.message === "verification_capacity" ? "browser_check_busy" : "browser_check_unavailable");
      }
      if (begun.cancelled) throw issue("browser_check_denied");
      run = begun;
      const cancel = () => { void service.cancel(run.id, scope).catch(() => {}); };
      signal.addEventListener("abort", cancel, { once: true });
      try {
        const steps = [];
        let controls = [];
        const perform = async (action, label) => {
          signal.throwIfAborted();
          const result = await service.perform(run.id, scope, action);
          if (result.snapshot) controls = result.snapshot.controls;
          steps.push(label ? { ...result, label } : result);
          return result;
        };
        const target = async (label, role) => {
          await perform({ type: "snapshot" });
          return controls.find((control) => same(control.label, label) && (!role || control.role === role));
        };
        for (const action of request.actions) {
          switch (action.type) {
            case "click": case "fill": case "select": case "key": {
              if (action.type === "key" && !action.label) { await perform({ type: "key", key: action.key }); break; }
              const control = await target(action.label, action.type === "click" ? action.role : undefined);
              if (!control) {
                signal.throwIfAborted();
                steps.push({ ...await service.fail(run.id, scope, action.type, "target_unavailable"), label: action.label });
                break;
              }
              const native = action.type === "click" ? { type: "click", target: control.target }
                : action.type === "fill" ? { type: "fill", target: control.target, text: action.text }
                  : action.type === "select" ? { type: "select", target: control.target, label: action.option }
                    : { type: "key", key: action.key, target: control.target };
              await perform(native, action.label);
              break;
            }
            case "expect": await perform({ type: "assert", condition: { kind: "page-text", includes: action.text } }); break;
            case "wait": await perform({ type: "wait", condition: { kind: "page-text", includes: action.text }, timeoutMs: action.timeoutMs }); break;
            case "navigate": await perform({ type: "navigate", path: action.path }); break;
            case "viewport": await perform({ type: "viewport", width: action.width, height: action.height, mobile: action.mobile === true }); break;
            default: await perform({ type: action.type });
          }
        }
        // Evidence for the agent: the page's controls now and one screenshot.
        await perform({ type: "snapshot" });
        if (!steps.some((step) => step.screenshot)) await perform({ type: "screenshot" });
        signal.throwIfAborted();
        const report = await service.finish(run.id, scope);
        const details = await service.readVerification(scope, report.id);
        return boundedResult({ report, steps, diagnostics: details.diagnostics, controls, discovered });
      } finally {
        signal.removeEventListener("abort", cancel);
      }
    } catch (error) {
      if (run) await runtime().cancel(run.id, scope).catch(() => {});
      if (signal.aborted) throw issue("browser_check_cancelled");
      if (/^browser_check_[a-z_]+$/.test(error?.code ?? "")) throw error;
      if (/^(?:invalid_|unsafe_input|action_limit)/.test(error?.message ?? "")) throw issue("browser_check_invalid");
      throw issue("browser_check_unavailable");
    } finally {
      if (active.get(key) === owner) active.delete(key);
    }
  }

  function bindBackend(record, backend) {
    if (!extensionPath) return undefined;
    const endpoint = startToolEndpoint({ name: "browser-check", issuePrefix: "browser_check", maxActive: 1, requestMs: 4 * 60_000,
      async authorize({ sessionId, cwd }) {
        const scope = await scopeOf(record, backend);
        const [actual, expected] = await Promise.all([fs.realpath(cwd).catch(() => undefined), fs.realpath(scope?.root ?? "").catch(() => undefined)]);
        if (scope?.sessionId !== sessionId || !actual || !expected || pathKey(actual) !== pathKey(expected) || !await isCurrent(record, backend, scope)) {
          throw issue("browser_check_scope_unavailable");
        }
        return { record, scope };
      },
      run: (actor, input, { signal }) => check(actor.record, backend, actor.scope, input, signal),
    });
    void endpoint.ready.catch(() => endpoint.close());
    return { environment: endpoint.environment, tools: [TOOL], extensions: [extensionPath], ready: endpoint.ready,
      cancelCurrent() { endpoint.cancelCurrent(); }, close() { endpoint.close(); } };
  }

  return {
    bindBackend, check,
    /** Forget origin approvals for a session that ended or changed. */
    forget(sessionId) { for (const grant of approved) if (grant.split("\0")[1] === sessionId) approved.delete(grant); },
    async dispose() { await verifier?.dispose(); verifier = undefined; },
  };
}

module.exports = { createBrowserCheck, checkRequest, boundedResult, BROWSER_CHECK_TOOL: TOOL };
