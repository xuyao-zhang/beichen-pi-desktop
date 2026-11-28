import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const { selectModelKeepingThinking, selectThinkingLevel, validLevel } = require("../electron/workbench/thinking-selection.cjs");

// A backend that behaves like Pi 0.84.4 RPC: set_model resets the level to the
// global default and set_thinking_level clamps to the model's supported levels.
function fakePi({ models, model, level = "low", defaultLevel = "medium" }) {
  const state = { model, thinkingLevel: level, isStreaming: false, isCompacting: false, pendingMessageCount: 0 };
  const commands = [];
  const clamp = (wanted) => {
    const supported = models[state.model];
    return supported.includes(wanted) ? wanted : supported.at(-1);
  };
  return {
    state,
    commands,
    async command(input, timeout) {
      commands.push({ type: input.type, timeout });
      if (input.type === "get_state") return { model: { id: state.model, provider: "fixture" }, ...state };
      if (input.type === "get_available_thinking_levels") return { levels: models[state.model] };
      if (input.type === "set_model") {
        state.model = input.modelId;
        state.thinkingLevel = clamp(defaultLevel);
        return {};
      }
      if (input.type === "set_thinking_level") {
        state.thinkingLevel = clamp(input.level);
        return {};
      }
      throw new Error("unexpected " + input.type);
    },
  };
}

const models = { reasoner: ["off", "minimal", "low", "medium", "high"], plain: ["off"] };

test("a model switch keeps the level chosen in this window and Pi clamps it", async () => {
  const pi = fakePi({ models, model: "reasoner", level: "high" });
  const plain = await selectModelKeepingThinking(pi, { provider: "fixture", modelId: "plain", preferred: "high" });
  assert.equal(plain.state.thinkingLevel, "off", "a model without reasoning runs at off");
  assert.deepEqual(plain.levels, ["off"]);
  const back = await selectModelKeepingThinking(pi, { provider: "fixture", modelId: "reasoner", preferred: "high" });
  assert.equal(back.state.thinkingLevel, "high", "the preference survives the clamp");
  assert(pi.commands.every((command) => command.timeout === 15_000), "every control command is bounded");
});

test("an explicit level is applied once and invalid levels are refused before Pi sees them", async () => {
  const pi = fakePi({ models, model: "reasoner" });
  const chosen = await selectThinkingLevel(pi, "minimal");
  assert.equal(chosen.state.thinkingLevel, "minimal");
  assert.equal(pi.commands.filter((command) => command.type === "set_thinking_level").length, 1);
  const before = pi.commands.length;
  await assert.rejects(selectThinkingLevel(pi, "turbo"), /思考强度无效/);
  await assert.rejects(selectModelKeepingThinking(pi, { provider: "", modelId: "plain" }), /模型参数无效/);
  assert.equal(pi.commands.length, before);
  assert.equal(validLevel("xhigh"), true);
  assert.equal(validLevel(3), false);
});

test("model and level changes are refused while a turn is running", async () => {
  for (const busy of [{ isStreaming: true }, { isCompacting: true }, { pendingMessageCount: 2 }]) {
    const pi = fakePi({ models, model: "reasoner" });
    Object.assign(pi.state, busy);
    await assert.rejects(selectThinkingLevel(pi, "high"), /当前回合结束后/);
    await assert.rejects(selectModelKeepingThinking(pi, { provider: "fixture", modelId: "plain", preferred: "low" }), /当前回合结束后/);
    assert(!pi.commands.some((command) => command.type.startsWith("set_")), JSON.stringify(busy));
  }
});

test("the window's own fence is re-checked around every await", async () => {
  const pi = fakePi({ models, model: "reasoner" });
  let calls = 0;
  const assertIdle = () => {
    calls += 1;
    if (calls === 3) throw new Error("window changed");
  };
  await assert.rejects(selectModelKeepingThinking(pi, { provider: "fixture", modelId: "plain", preferred: "high", assertIdle }), /window changed/);
  assert.equal(pi.state.model, "plain", "set_model ran before the fence closed");
  assert(!pi.commands.some((command) => command.type === "set_thinking_level"), "no level is applied after the fence closed");
});
