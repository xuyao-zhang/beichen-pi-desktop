import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import commands from "../electron/workbench/renderer-commands.cjs";

const { assertRendererCommand, assertRendererRaw, RENDERER_COMMANDS } = commands;

test("a window can send the Pi commands the app uses and nothing that writes files or changes engine settings", () => {
  for (const payload of [{ type: "get_state" }, { type: "get_messages" }, { type: "get_entries" }, { type: "get_commands" },
    { type: "get_available_models" }, { type: "get_available_thinking_levels" }, { type: "get_session_stats" }, { type: "abort" },
    { type: "clear_queue" }, { type: "new_session" }, { type: "compact", customInstructions: "keep decisions" },
    { type: "prompt", message: "hi", images: [], streamingBehavior: "steer" }, { type: "steer", message: "also" }]) {
    assert.equal(assertRendererCommand(payload), payload, payload.type);
  }
  for (const payload of [
    { type: "export_html", outputPath: "C:\\Users\\Public\\x.html" }, { type: "set_auto_compaction", enabled: false },
    { type: "set_steering_mode", mode: "all" }, { type: "cycle_model" }, { type: "bash", command: "whoami" }, { type: "abort_bash" },
    { type: "set_model", provider: "x", modelId: "y" }, { type: "switch_session", sessionPath: "C:\\other.jsonl" },
    { type: "get_state", extra: 1 }, { type: "prompt" }, { type: "prompt", message: "x", outputPath: "y" },
    { type: "compact", customInstructions: 7 }, ["get_state"], null, "get_state", Object.create({ type: "get_state" }),
  ]) {
    assert.throws(() => assertRendererCommand(payload), /cannot be sent from the window/, JSON.stringify(payload));
  }
});

test("raw input is only an answer to a dialog Pi opened for this window", () => {
  const pending = new Set(["dialog-1"]);
  assert.ok(assertRendererRaw({ type: "extension_ui_response", id: "dialog-1", confirmed: true }, pending));
  assert.ok(assertRendererRaw({ type: "extension_ui_response", id: "dialog-1", value: "option" }, pending));
  assert.ok(assertRendererRaw({ type: "extension_ui_response", id: "dialog-1", cancelled: true }, pending));
  assert.throws(() => assertRendererRaw({ type: "extension_ui_response", id: "forged", confirmed: true }, pending), /no longer open/);
  assert.throws(() => assertRendererRaw({ type: "extension_ui_response", id: "dialog-1", confirmed: "yes" }, pending), /cannot be sent/);
  assert.throws(() => assertRendererRaw({ type: "extension_ui_response", id: "dialog-1", cancelled: false }, pending), /cannot be sent/);
  assert.throws(() => assertRendererRaw({ type: "extension_ui_response", id: "dialog-1", confirmed: true, payload: {} }, pending), /cannot be sent/);
  assert.throws(() => assertRendererRaw({ type: "prompt", message: "x" }, pending), /cannot be sent/);
  assert.throws(() => assertRendererRaw({ type: "set_auto_retry", enabled: false }, pending), /cannot be sent/);
});

test("every command type the renderer sends is on the list", () => {
  const app = fs.readFileSync(fileURLToPath(new URL("../src/App.tsx", import.meta.url)), "utf8");
  const sent = new Set([...app.matchAll(/command(?:<[^>]*>)?\(\{\s*type:\s*"([a-z_]+)"/g)].map((match) => match[1]));
  assert.ok(sent.size >= 8, [...sent].join(","));
  for (const type of sent) assert.ok(RENDERER_COMMANDS.has(type), type);
});
