"use strict";

// Reasoning level selection between turns.
//
// The level is a per-window choice that applies to the next submitted turn.
// Pi's set_model replaces the current level with Pi's global default, so a
// model switch would silently drop the level chosen in this window. The
// selection here keeps the chosen level across model switches and lets Pi
// clamp it to what the newly selected model supports. A request's actual
// reasoning budget therefore follows the selected model's capability while
// the user's choice is preserved for models that support it.
//
// Changing the model or level is refused while a turn is running so a level
// always belongs to a whole turn.

const LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
const CONTROL_TIMEOUT = 15_000;

function validLevel(level) {
  return typeof level === "string" && LEVELS.includes(level);
}

function busyState(state) {
  return Boolean(state?.isStreaming || state?.isCompacting || state?.pendingMessageCount > 0);
}

async function readSelection(backend) {
  const [state, available] = await Promise.all([
    backend.command({ type: "get_state" }, CONTROL_TIMEOUT),
    backend.command({ type: "get_available_thinking_levels" }, CONTROL_TIMEOUT),
  ]);
  return { state, levels: Array.isArray(available?.levels) && available.levels.length ? available.levels : ["off"] };
}

async function assertBetweenTurns(backend, assertIdle) {
  assertIdle?.();
  const state = await backend.command({ type: "get_state" }, CONTROL_TIMEOUT);
  if (busyState(state)) throw new Error("请在当前回合结束后再切换模型或思考强度");
  assertIdle?.();
  return state;
}

/** Applies an explicit level chosen by the user. Pi clamps it to the active model. */
async function selectThinkingLevel(backend, level, { assertIdle } = {}) {
  if (!validLevel(level)) throw new Error("思考强度无效");
  await assertBetweenTurns(backend, assertIdle);
  await backend.command({ type: "set_thinking_level", level }, CONTROL_TIMEOUT);
  return readSelection(backend);
}

/**
 * Switches the model and re-applies the preferred level, which Pi clamps to
 * the new model's supported levels (for example `off` for a model without
 * reasoning). The preference itself is unchanged by the clamp.
 */
async function selectModelKeepingThinking(backend, { provider, modelId, preferred, assertIdle }) {
  if (typeof provider !== "string" || !provider || typeof modelId !== "string" || !modelId) throw new Error("模型参数无效");
  await assertBetweenTurns(backend, assertIdle);
  await backend.command({ type: "set_model", provider, modelId }, CONTROL_TIMEOUT);
  let selection = await readSelection(backend);
  if (validLevel(preferred) && selection.state?.thinkingLevel !== preferred) {
    assertIdle?.();
    await backend.command({ type: "set_thinking_level", level: preferred }, CONTROL_TIMEOUT);
    selection = await readSelection(backend);
  }
  return selection;
}

module.exports = { LEVELS, validLevel, selectThinkingLevel, selectModelKeepingThinking };
