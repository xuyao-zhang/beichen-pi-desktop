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

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const permissionPreferences = require("./permission-preferences.cjs");
const { normalizePermissionMode, SUBMIT_PLAN_TOOL } = require("./permissions.cjs");
const { createModeChannels, normalizeChannelPlan, PERMISSION_CHANNEL_ENV } = require("./permission-mode-channel.cjs");
const { readRules } = require("./permission-rules.cjs");
const { resolveWorkspaceRules } = require("./project-permission-rules.cjs");

const PLAN_TITLE = "北辰计划 · Plan";
const PLAN_DECISIONS = new Set(["accept-edits", "manual", "keep-planning"]);
const FEEDBACK_LIMIT = 8_000;
const APPROVAL_STATUS = "beichen.approval";
const APPROVAL_NAME = /^审批 · Approval: ([a-f0-9]{24})$/m;
const APPROVED_PLANS_FILE = "approved-plans.json";
const MAX_STORED_PLANS = 64;
const SUMMARY_LIMIT = 8_000;

let projectTrustProvider = null;

/** Registers a lazy provider `() => projectTrustStore` so live sessions merge trusted project rules. */
function registerProjectTrustProvider(provider) {
  projectTrustProvider = typeof provider === "function" ? provider : null;
}

function issue(code) { return Object.assign(new Error(code), { code }); }

/** "北辰计划 · Plan · <artifact id>#<revision>" → the artifact the plan card shows, if any. */
function parsePlanTitle(title) {
  if (typeof title !== "string" || !title.startsWith(PLAN_TITLE)) return undefined;
  const match = /^ · ([A-Za-z\d][A-Za-z\d._-]{0,127})#(\d{1,9})$/.exec(title.slice(PLAN_TITLE.length));
  return { artifact: match ? { id: match[1], revision: Number(match[2]) } : null };
}

/** Extracts normalized `{ id, title, summary, steps, updatedAt, sessionId }` from a submitted Markdown plan. */
function extractPlanSummary(rawTitle, markdown, { id, sessionId = null, updatedAt = Date.now() } = {}) {
  const body = typeof markdown === "string" ? markdown.replace(/\r\n/g, "\n").trim() : "";
  const headingTitle = /^#{1,3}\s+(.+?)\s*#*\s*$/m.exec(body)?.[1]?.trim();
  const title = (typeof rawTitle === "string" && rawTitle.trim() ? rawTitle.trim() : headingTitle || "Plan").slice(0, 200);
  const steps = [];
  const pushStep = (value) => {
    const clean = value.replace(/\s+/g, " ").trim().slice(0, 300);
    if (!clean || steps.includes(clean) || steps.length >= 40) return;
    steps.push(clean);
  };
  for (const line of body.split("\n")) {
    const subheading = /^#{2,3}\s+(.+?)\s*#*\s*$/.exec(line);
    if (subheading) { pushStep(subheading[1]); continue; }
    const item = /^\s*(?:\d+[.)]|[-*])\s+\[?\s?[xX ]?\]?\s*(.+)$/.exec(line);
    if (item) pushStep(item[1]);
  }
  const summary = (body || title).slice(0, SUMMARY_LIMIT);
  const planId = (typeof id === "string" && id.trim()
    ? id.trim()
    : `plan-${crypto.createHash("sha256").update(`${title}\n${summary}`).digest("hex").slice(0, 12)}`).slice(0, 160);
  return {
    id: planId,
    title,
    summary,
    steps,
    updatedAt: Number.isFinite(updatedAt) ? Math.trunc(updatedAt) : Date.now(),
    sessionId: typeof sessionId === "string" && sessionId.trim() ? sessionId.trim().slice(0, 200) : null,
  };
}

/** Formats an approved plan block for automatic re-injection after context compaction. */
function formatPlanReinjection(plan) {
  const normalized = normalizeChannelPlan(plan);
  if (!normalized) return "";
  const lines = [
    "[Approved Execution Plan — Preserved Across Compaction]",
    `Title: ${normalized.title}`,
    `Plan ID: ${normalized.id}`,
  ];
  if (normalized.steps.length) {
    lines.push("", "Approved Steps:");
    normalized.steps.forEach((step, index) => lines.push(`${index + 1}. ${step}`));
  }
  lines.push("", "Plan Summary:", normalized.summary);
  lines.push(
    "",
    "Continue executing this approved plan cleanly from where you left off. Do not re-submit for plan approval unless requirements change.",
  );
  return lines.join("\n");
}

function readStoredPlans(file) {
  const map = new Map();
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    const entries = parsed && typeof parsed === "object" && !Array.isArray(parsed) && parsed.sessions && typeof parsed.sessions === "object"
      ? Object.entries(parsed.sessions)
      : [];
    for (const [sessionId, raw] of entries) {
      const normalized = normalizeChannelPlan({ ...raw, sessionId });
      if (normalized && normalized.sessionId) map.set(normalized.sessionId, normalized);
    }
  } catch { /* missing or unreadable */ }
  return map;
}

function writeStoredPlans(file, map) {
  const ordered = [...map.entries()]
    .sort(([, a], [, b]) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
    .slice(0, MAX_STORED_PLANS);
  const payload = JSON.stringify({ v: 1, sessions: Object.fromEntries(ordered) }, null, 2) + "\n";
  const staging = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  const handle = fs.openSync(staging, "w");
  try {
    fs.writeSync(handle, payload, "utf8");
    fs.fsyncSync(handle);
  } finally {
    fs.closeSync(handle);
  }
  fs.renameSync(staging, file);
}

/**
 * runtime(): the WorkbenchRuntime (life(record).stop is the Stop fence);
 * writeAppSettings(update): stores app settings atomically;
 * raw(record, payload): sends a dialog answer to the window's Pi;
 * workspaceToolsEnabled(config): whether a backend runs the permission extension.
 */
function createPermissionModes({ directory, runtime, writeAppSettings, readAppSettings, raw, workspaceToolsEnabled, isProjectTrusted }) {
  for (const [name, value] of Object.entries({ runtime, writeAppSettings, readAppSettings, raw, workspaceToolsEnabled })) {
    if (typeof value !== "function") throw new TypeError(`${name} is required`);
  }
  const channels = createModeChannels(directory);
  const plansFile = path.join(directory, APPROVED_PLANS_FILE);
  const approvedPlans = readStoredPlans(plansFile);

  function trustedFor(cwd) {
    if (typeof cwd !== "string" || !cwd) return false;
    if (typeof isProjectTrusted === "function") {
      try { return Boolean(isProjectTrusted(cwd)); } catch { return false; }
    }
    if (typeof projectTrustProvider === "function") {
      try { return projectTrustProvider()?.view?.(cwd)?.state === "trusted"; } catch { return false; }
    }
    return false;
  }

  function effectiveRulesFor(cwd, userRules) {
    const base = readRules(userRules ?? readAppSettings()?.permissionRules);
    return resolveWorkspaceRules(base, cwd, trustedFor(cwd));
  }

  function persistApprovedPlan(record, plan) {
    const normalized = normalizeChannelPlan(plan);
    if (!normalized) return undefined;
    record.approvedPlan = normalized;
    if (normalized.sessionId) {
      approvedPlans.set(normalized.sessionId, normalized);
      try { writeStoredPlans(plansFile, approvedPlans); } catch { /* in-memory + channel sidecar still active */ }
    }
    try { record.backend?.permissionChannel?.setPlan(normalized); } catch { /* channel may not be open yet */ }
    return normalized;
  }

  // Composed into the backend's project-env binding: the channel file and the Plan tool.
  function bindBackend(record, backend) {
    if (!workspaceToolsEnabled(backend.config)) return undefined;
    const channel = channels.open(
      normalizePermissionMode(backend.config.permissionMode),
      effectiveRulesFor(backend.config?.cwd, readAppSettings()?.permissionRules),
    );
    backend.permissionChannel = channel;
    if (record.approvedPlan) {
      try { channel.setPlan(record.approvedPlan); } catch { /* best-effort sync */ }
    }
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
  //   change is also answered here. Pi ignores that late answer; the runtime stops counting the card as waiting;
  // - compaction_end: mark any approved plan for automatic post-compaction re-injection.
  function trackDialog(record, backend, payload) {
    if (!payload || typeof payload !== "object") return;
    if (payload.type === "compaction_end" && !payload.aborted && record.backend === backend) {
      const plan = record.approvedPlan ?? backend?.permissionChannel?.getPlan?.();
      if (plan && backend?.permissionChannel) {
        const marked = { ...plan, needsReinjection: true, compactedAt: Date.now() };
        record.approvedPlan = marked;
        try { backend.permissionChannel.setPlan(marked); } catch { /* ignore */ }
      }
      return;
    }
    if (payload.type !== "extension_ui_request" || typeof payload.id !== "string") return;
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
    const parsedTitle = payload.method === "editor" ? parsePlanTitle(payload.title) : undefined;
    if (!parsedTitle) return;
    if (record.planDialogs?.backend !== backend) record.planDialogs = { backend, ids: new Set(), payloads: new Map() };
    record.planDialogs.ids.add(payload.id);
    record.planDialogs.payloads.set(payload.id, {
      artifact: parsedTitle.artifact,
      prefill: typeof payload.prefill === "string" ? payload.prefill : "",
    });
    if (record.planDialogs.ids.size > 8) {
      const oldest = record.planDialogs.ids.values().next().value;
      record.planDialogs.ids.delete(oldest);
      record.planDialogs.payloads.delete(oldest);
    }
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
    const effective = effectiveRulesFor(record.config?.cwd, rules);
    channel.write({ mode: current.mode, sessionId: current.sessionId, rules: effective });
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
    const pending = record.planDialogs?.payloads?.get(id);
    const planSessionId = record.backend?.permissionChannel?.current()?.sessionId ?? null;
    let config = { ...record.config, sessionPath: undefined };
    if (decision !== "keep-planning") {
      if (normalizePermissionMode(record.config.permissionMode) !== "plan") throw issue("plan_decision_not_planning");
      config = await switchMode(record, decision);
      if (!config) throw issue("plan_decision_unavailable");
    }
    if (runtime().life(record).stop) throw issue("plan_decision_stopped");
    record.planDialogs.ids.delete(id);
    record.planDialogs.payloads?.delete(id);
    if (decision !== "keep-planning") {
      const artifactId = pending?.artifact ? `${pending.artifact.id}#${pending.artifact.revision}` : undefined;
      const approved = extractPlanSummary(undefined, pending?.prefill || "# Plan", {
        id: artifactId,
        sessionId: planSessionId,
        updatedAt: Date.now(),
      });
      persistApprovedPlan(record, approved);
    }
    await raw(record, { type: "extension_ui_response", id, value: JSON.stringify({ decision, ...(feedback ? { feedback } : {}) }) });
    return config;
  }

  /** Current Plan mode & approved plan snapshot for `permission-rules:plan-state`. */
  function getPlanState(record) {
    const active = normalizePermissionMode(record?.config?.permissionMode) === "plan";
    const plan = record?.approvedPlan ?? record?.backend?.permissionChannel?.getPlan?.();
    if (!plan) return { active };
    return {
      active,
      approvedPlan: {
        id: plan.id,
        title: plan.title,
        summary: plan.summary,
        updatedAt: plan.updatedAt,
      },
    };
  }

  function getApprovedPlanForSession(sessionId) {
    return typeof sessionId === "string" && sessionId ? approvedPlans.get(sessionId) : undefined;
  }

  function setApprovedPlan(record, plan) {
    return persistApprovedPlan(record, plan);
  }

  return Object.freeze({
    bindBackend, switchMode, live, trackDialog, isPlanDialog, decide, denyWithComment, publishRules,
    getPlanState, getApprovedPlanForSession, setApprovedPlan,
  });
}

module.exports = {
  createPermissionModes, parsePlanTitle, extractPlanSummary, formatPlanReinjection, registerProjectTrustProvider,
  PLAN_TITLE, PLAN_DECISIONS,
};
