"use strict";

// The Pi RPC commands a window may send through pi:command and pi:raw.
//
// Pi's RPC surface also has commands that write files anywhere (export_html
// with an outputPath), change engine settings behind the app's back
// (set_auto_compaction, set_steering_mode, cycle_model, ...) or run shell
// commands. The renderer needs none of them, so each window gets a fixed
// allowlist with the fields each command may carry. The host's own code calls
// the runtime directly and is not limited by this list.

const READS = ["get_state", "get_messages", "get_entries", "get_commands", "get_available_models",
  "get_available_thinking_levels", "get_session_stats"];
const PROMPT_FIELDS = ["message", "images", "streamingBehavior", "projectReferences", "workspaceReferences", "pdfEvidence", "transcriptQuotes"];

const COMMANDS = new Map([
  ...READS.map((type) => [type, []]),
  ["prompt", PROMPT_FIELDS],
  ["steer", ["message", "images"]],
  ["follow_up", ["message", "images"]],
  ["abort", []],
  ["clear_queue", []],
  ["new_session", ["parentSession"]],
  ["compact", ["customInstructions"]],
]);
const UI_RESPONSE_FIELDS = new Set(["type", "id", "value", "confirmed", "cancelled"]);

function refused(type) {
  const name = typeof type === "string" ? type.slice(0, 40) : "";
  return Object.assign(new Error(`此 Pi 命令不能从窗口发送：${name} · This Pi command cannot be sent from the window: ${name}`),
    { code: "renderer_command_refused" });
}

function plainObject(value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype);
}

/** Throws unless `payload` is a command the window may send, with only the fields it may carry. */
function assertRendererCommand(payload) {
  if (!plainObject(payload) || typeof payload.type !== "string") throw refused(payload?.type);
  const fields = COMMANDS.get(payload.type);
  if (!fields) throw refused(payload.type);
  for (const key of Object.keys(payload)) {
    if (key !== "type" && !fields.includes(key)) throw refused(`${payload.type}.${key}`);
  }
  if ((payload.type === "prompt" || payload.type === "steer" || payload.type === "follow_up") && typeof payload.message !== "string") {
    throw refused(payload.type);
  }
  if (payload.type === "compact" && payload.customInstructions !== undefined &&
    (typeof payload.customInstructions !== "string" || payload.customInstructions.length > 8_000)) throw refused("compact");
  if (payload.type === "new_session" && payload.parentSession !== undefined && typeof payload.parentSession !== "string") {
    throw refused("new_session");
  }
  return payload;
}

/**
 * pi:raw carries only answers to a dialog Pi actually opened for this window:
 * the id must be one of `pendingIds`.
 */
function assertRendererRaw(payload, pendingIds) {
  if (!plainObject(payload) || payload.type !== "extension_ui_response") throw refused(payload?.type);
  if (typeof payload.id !== "string" || !payload.id || payload.id.length > 200 || !pendingIds?.has?.(payload.id)) {
    throw Object.assign(new Error("这个对话框已结束 · This dialog is no longer open"), { code: "renderer_dialog_unknown" });
  }
  for (const key of Object.keys(payload)) if (!UI_RESPONSE_FIELDS.has(key)) throw refused(`extension_ui_response.${key}`);
  if (payload.confirmed !== undefined && typeof payload.confirmed !== "boolean") throw refused("extension_ui_response.confirmed");
  if (payload.cancelled !== undefined && payload.cancelled !== true) throw refused("extension_ui_response.cancelled");
  if (payload.value !== undefined && (typeof payload.value !== "string" || payload.value.length > 1_000_000)) {
    throw refused("extension_ui_response.value");
  }
  return payload;
}

module.exports = { assertRendererCommand, assertRendererRaw, RENDERER_COMMANDS: COMMANDS };
