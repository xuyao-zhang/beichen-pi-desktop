"use strict";

// Live permission modes for the desktop's Pi processes.
//
// Each workbench Pi process gets a mode channel (permission-mode-channel.cjs)
// before it starts. Picking a mode, or approving a plan, rewrites that channel
// instead of restarting Pi: the permission extension applies the new mode to
// the next tool call, re-decides an approval card that is open, and changes the
// tools offered before the next model request. The Pi PID, Side Chat and every
// grant stay as they are.
//
// Stop ordering: once Stop is requested (the runtime's life.stop), no mode
// change and no plan decision is accepted, so nothing released by a mode change
// can reach Pi before it applied the abort. The runtime settles the plan card
// as cancelled after the abort, like every other dialog.

const permissionPreferences = require("./permission-preferences.cjs");
const { normalizePermissionMode, SUBMIT_PLAN_TOOL } = require("./permissions.cjs");
const { createModeChannels, PERMISSION_CHANNEL_ENV } = require("./permission-mode-channel.cjs");
const { readRules } = require("./permission-rules.cjs");

const PLAN_TITLE = "北辰计划 · Plan";
const PLAN_DECISIONS = new Set(["accept-edits", "manual", "keep-planning"]);
const FEEDBACK_LIMIT = 8_000;
const APPROVAL_STATUS = "beichen.approval";
const APPROVAL_NAME = /^审批 · Approval: ([a-f0-9]{24})$/m;

function issue(code) { return Object.assign(new Error(code), { code }); }

/** "北辰计划 · Plan · <artifact id>#<revision>" → the artifact the plan card shows, if any. */
function parsePlanTitle(title) {
  if (typeof title !== "string" || !title.startsWith(PLAN_TITLE)) return undefined;
  const match = /^ · ([A-Za-z\d][A-Za-z\d._-]{0,127})#(\d{1,9})$/.exec(title.slice(PLAN_TITLE.length));
  return { artifact: match ? { id: match[1], revision: Number(match[2]) } : null };
}

/**
 * runtime(): the WorkbenchRuntime (life(record).stop is the Stop fence);
 * writeAppSettings(update): stores app settings atomically;
 * raw(record, payload): sends a dialog answer to the window's Pi;
 * workspaceToolsEnabled(config): whether a backend runs the permission extension.
 */
function createPermissionModes({ directory, runtime, writeAppSettings, readAppSettings, raw, workspaceToolsEnabled }) {
  for (const [name, value] of Object.entries({ runtime, writeAppSettings, readAppSettings, raw, workspaceToolsEnabled })) {
    if (typeof value !== "function") throw new TypeError(`${name} is required`);
  }
  const channels = createModeChannels(directory);

  // Composed into the backend's project-env binding: the channel file and the Plan tool.
  function bindBackend(record, backend) {
    if (!workspaceToolsEnabled(backend.config)) return undefined;
    const channel = channels.open(normalizePermissionMode(backend.config.permissionMode), readRules(readAppSettings()?.permissionRules));
    backend.permissionChannel = channel;
    return {
      environment: { [PERMISSION_CHANNEL_ENV]: channel.file },
      tools: [SUBMIT_PLAN_TOOL],
      close() {
        if (backend.permissionChannel === channel) backend.permissionChannel = undefined;
        channel.close();
        if (record.planDialogs?.backend === backend) record.planDialogs = undefined;
      },
    };
  }

  function fence(record) {
    const life = runtime().life(record);
    if (life.stop) throw issue("permission_mode_stopping");
    if (life.transition || record.backendRestartPromise) throw issue("permission_mode_switching");
    return life;
  }

  /** True when `record`'s running Pi can take a mode change without a restart. */
  function live(record) {
    const backend = record.backend;
    return Boolean(backend?.permissionChannel && backend.child && !record.closed);
  }

  /**
   * Applies `mode` to the window's running Pi. Plan is bound to the current Pi
   * session. Returns the window config, or undefined when Pi is not running
   * with a channel (the caller restarts it instead).
   */
  async function switchMode(record, requested) {
    const mode = permissionPreferences.requireSelectableMode(readAppSettings(), requested);
    if (!live(record)) return undefined;
    const backend = record.backend;
    let life = fence(record);
    let sessionId = null;
    if (mode === "plan") {
      const generation = life.generation;
      const state = await backend.command({ type: "get_state" }, 15_000);
      life = fence(record);
      if (record.backend !== backend || !live(record) || life.generation !== generation) throw issue("permission_mode_scope_changed");
      if (typeof state?.sessionId !== "string" || !state.sessionId) throw issue("permission_mode_scope_changed");
      sessionId = state.sessionId;
    }
    backend.permissionChannel.write({ mode, sessionId });
    record.config.permissionMode = mode;
    if (backend.config !== record.config) backend.config.permissionMode = mode;
    // Plan and Bypass are never stored; the others are remembered for this folder.
    try { writeAppSettings((current) => permissionPreferences.rememberMode(current, record.config.cwd, mode)); }
    catch { /* The live mode applies even if the preference cannot be stored. */ }
    return { ...record.config, sessionPath: undefined };
  }

  // Pi events of a window's backend:
  // - plan cards the extension opened (only decide() answers them);
  // - approval cards by their "审批 · Approval:" name, so a card the extension settled itself after a mode
  //   change is also answered here. Pi ignores that late answer; the runtime stops counting the card as waiting.
  function trackDialog(record, backend, payload) {
    if (payload?.type !== "extension_ui_request" || typeof payload.id !== "string") return;
    if (payload.method === "confirm" && typeof payload.message === "string") {
      const nonce = APPROVAL_NAME.exec(payload.message)?.[1];
      if (!nonce) return;
      if (record.approvalCards?.backend !== backend) record.approvalCards = { backend, ids: new Map() };
      record.approvalCards.ids.set(nonce, payload.id);
      if (record.approvalCards.ids.size > 32) record.approvalCards.ids.delete(record.approvalCards.ids.keys().next().value);
      return;
    }
    if (payload.method === "setStatus" && payload.statusKey === APPROVAL_STATUS && typeof payload.statusText === "string") {
      const nonce = /^settled ([a-f0-9]{24}) /.exec(payload.statusText)?.[1];
      const id = nonce && record.approvalCards?.backend === backend ? record.approvalCards.ids.get(nonce) : undefined;
      if (!id || record.backend !== backend) return;
      record.approvalCards.ids.delete(nonce);
      void Promise.resolve().then(() => raw(record, { type: "extension_ui_response", id, cancelled: true })).catch(() => undefined);
      return;
    }
    if (payload.method !== "editor" || !parsePlanTitle(payload.title)) return;
    if (record.planDialogs?.backend !== backend) record.planDialogs = { backend, ids: new Set() };
    record.planDialogs.ids.add(payload.id);
    if (record.planDialogs.ids.size > 8) record.planDialogs.ids.delete(record.planDialogs.ids.values().next().value);
  }

  /**
   * Denies an open approval card with a note for the model: the note is stored for that card first, then the card
   * is answered "not approved", so the extension finds the note when the denial reaches it. Refused during Stop.
   */
  async function denyWithComment(record, input) {
    if (!input || typeof input !== "object" || typeof input.id !== "string" || typeof input.comment !== "string") {
      throw issue("approval_comment_invalid");
    }
    const backend = record.backend;
    const channel = backend?.permissionChannel;
    const cards = record.approvalCards?.backend === backend ? record.approvalCards.ids : undefined;
    const approvalId = cards ? [...cards].find(([, dialog]) => dialog === input.id)?.[0] : undefined;
    if (!channel || !approvalId) throw issue("approval_comment_unknown");
    if (runtime().life(record).stop) throw issue("approval_comment_stopping");
    channel.comment(approvalId, input.comment);
    cards.delete(approvalId);
    await raw(record, { type: "extension_ui_response", id: input.id, confirmed: false });
    return true;
  }

  /** Hands changed permission rules to the window's running Pi; they apply from its next tool call. */
  function publishRules(record, rules) {
    const channel = record.backend?.permissionChannel;
    const current = channel?.current();
    if (!current || record.closed) return false;
    channel.write({ mode: current.mode, sessionId: current.sessionId, rules: readRules(rules) });
    return true;
  }

  function isPlanDialog(record, id) {
    return record.planDialogs?.backend === record.backend && record.planDialogs.ids.has(id);
  }

  /**
   * The person's answer to a plan card: approve into Accept Edits or Manual
   * (the mode switches first, then Pi gets the answer), or keep planning with
   * feedback for the same turn.
   */
  async function decide(record, input) {
    if (!input || typeof input !== "object" || Array.isArray(input)) throw issue("plan_decision_invalid");
    const { id, decision } = input;
    if (typeof id !== "string" || !PLAN_DECISIONS.has(decision)) throw issue("plan_decision_invalid");
    const feedback = decision === "keep-planning" && typeof input.feedback === "string" ? input.feedback.trim().slice(0, FEEDBACK_LIMIT) : "";
    if (!isPlanDialog(record, id)) throw issue("plan_decision_unknown");
    const life = runtime().life(record);
    if (life.stop) throw issue("plan_decision_stopped");
    let config = { ...record.config, sessionPath: undefined };
    if (decision !== "keep-planning") {
      if (normalizePermissionMode(record.config.permissionMode) !== "plan") throw issue("plan_decision_not_planning");
      config = await switchMode(record, decision);
      if (!config) throw issue("plan_decision_unavailable");
    }
    if (runtime().life(record).stop) throw issue("plan_decision_stopped");
    record.planDialogs.ids.delete(id);
    await raw(record, { type: "extension_ui_response", id, value: JSON.stringify({ decision, ...(feedback ? { feedback } : {}) }) });
    return config;
  }

  return Object.freeze({ bindBackend, switchMode, live, trackDialog, isPlanDialog, decide, denyWithComment, publishRules });
}

module.exports = { createPermissionModes, parsePlanTitle, PLAN_TITLE, PLAN_DECISIONS };
