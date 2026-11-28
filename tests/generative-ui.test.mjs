import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { generativeUiCommand, generativeUiIssue } from "../src/generativeUi.ts";
import { builtinSlashCommands } from "../src/slashCommands.ts";

// O12: /generative_ui asks the Agent for an interactive artifact; its controls
// accept only declared values, the same values always give the same views,
// and the execution boundary is the declarative schema: no code ever runs.
const require = createRequire(import.meta.url);
const { validatePublication, evaluateInteractive } = require("../electron/artifacts/schema.cjs");
const { debugArtifact } = require("./fixtures/generative-ui.cjs");

test("/generative_ui becomes one ordinary prompt asking for an interactive artifact", () => {
  const command = generativeUiCommand("/generative_ui  latency budget by region ");
  assert.equal(command.kind, "prompt");
  assert.match(command.text, /^Build interactive debug controls for: latency budget by region\n/);
  assert.match(command.text, /publish_artifact as kind "interactive"/);
  assert.match(command.text, /no code, HTML or script runs/);
  assert.deepEqual(generativeUiCommand("/generative_ui"), { kind: "missing-goal" });
  assert.deepEqual(generativeUiCommand("/generative_ui " + "x".repeat(4001)), { kind: "too-long" });
  assert.equal(generativeUiCommand("please /generative_ui x"), undefined);
  assert.equal(generativeUiCommand("/generative_uix"), undefined);
  assert.match(generativeUiIssue("zh", "missing-goal"), /generative_ui/);
  // Offered in the slash menu only where artifacts are available.
  assert.equal(builtinSlashCommands("en", { generative_ui: true }).find(({ name }) => name === "generative_ui")?.mode, "insert");
  assert.equal(builtinSlashCommands("en", { generative_ui: false }).some(({ name }) => name === "generative_ui"), false);
  assert.ok(builtinSlashCommands("zh", { generative_ui: true }).find(({ name }) => name === "generative_ui").description);
});

test("interactive controls accept only declared values and evaluate reproducibly inside the declarative boundary", async (t) => {
  const temporary = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(temporary, "beichen-generative-ui-"));
  t.after(async () => {
    const resolved = await fs.realpath(root);
    assert.equal(path.dirname(resolved), temporary);
    await fs.rm(resolved, { recursive: true, force: true });
  });
  const scope = { root, sessionId: "generative-session" };
  const published = await validatePublication(scope, { kind: "interactive", title: "Latency debug", content: debugArtifact });
  const content = JSON.parse(published.json);
  const initial = evaluateInteractive(content, {});
  assert.deepEqual(initial.controls, { threshold: 200, region: "eu", cached: false });
  assert.deepEqual(initial.views.map((view) => view.value ?? view.rows?.length ?? view.points.length), [2, 3, 3]);
  // Same values, same views; a state update is just new declared values.
  assert.deepEqual(evaluateInteractive(content, { threshold: 300 }), evaluateInteractive(content, { threshold: 300 }));
  assert.equal(evaluateInteractive(content, { threshold: 300 }).views[0].value, 3);
  assert.deepEqual(evaluateInteractive(content, { threshold: 200, region: "eu", cached: false }), initial);
  assert.deepEqual(evaluateInteractive(content, { region: "us", cached: true }).views.map((view) => view.value ?? view.rows?.length ?? view.points.length), [2, 2, 2]);
  // Inputs outside the declaration are refused.
  for (const bad of [{ unknown: 1 }, { threshold: 500 }, { threshold: "200" }, { region: "apac" }, { cached: "yes" }]) {
    assert.throws(() => evaluateInteractive(content, bad), /Invalid artifact/, JSON.stringify(bad));
  }
  // The boundary: no field can carry code, markup or a new control kind.
  const reject = (mutate) => assert.rejects(validatePublication(scope, { kind: "interactive", title: "Bad", content: mutate(structuredClone(debugArtifact)) }), /Invalid artifact/);
  await reject((value) => ({ ...value, script: "alert(1)" }));
  await reject((value) => { value.controls[0] = { ...value.controls[0], onChange: "fetch('/x')" }; return value; });
  await reject((value) => { value.controls.push({ id: "run", label: "Run", kind: "button", initial: false }); return value; });
  await reject((value) => { value.views[0] = { ...value.views[0], html: "<b>x</b>" }; return value; });
  await reject((value) => { value.views[1] = { ...value.views[1], kind: "iframe" }; return value; });
  await reject((value) => { value.datasets[0].rows[0][2] = "=cmd()"; return value; });
});
