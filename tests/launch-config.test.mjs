import assert from "node:assert/strict";
import test from "node:test";
import launch from "../electron/workbench/launch-config.cjs";

const { validateRendererRestartPatch, knownRoute } = launch;

test("a window can restart Pi only with the settings its controls offer", () => {
  for (const patch of [undefined, {}, { routeTier: "full" }, { routeTier: "light" }, { surface: "chatgpt" }, { profile: "ultra", routeTier: "full" },
    { cwd: "D:/work/project", routeTier: "full" }, { composerSuggestions: true }, { contextPolicy: "auto", contextTargetTokens: 8000 },
    { provider: "local", modelId: "qwen3-coder:30b", thinkingLevel: "high" }, { permissionMode: "manual" }]) {
    assert.doesNotThrow(() => validateRendererRestartPatch(patch), JSON.stringify(patch));
  }
  for (const patch of [{ routeTier: "medium" }, { surface: "terminal" }, { modelId: "--approve" }, { provider: "-a" }, { profile: "" },
    { thinkingLevel: "max" }, { sessionPath: "C:/x.jsonl" }, { inheritSessionSelection: true }, { initialWorkbenchReview: {} },
    { cwd: 7 }, { composerSuggestions: "yes" }, ["routeTier"], "full"]) {
    assert.throws(() => validateRendererRestartPatch(patch), /Invalid launch setting/, JSON.stringify(patch));
  }
});

test("only known surface and route pairs count as known routes", () => {
  assert.equal(knownRoute({ surface: "codex", routeTier: "full" }), true);
  assert.equal(knownRoute({ surface: "chatgpt", routeTier: "light" }), true);
  assert.equal(knownRoute({ surface: "codex", routeTier: "medium" }), false);
  assert.equal(knownRoute({}), false);
});
