import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { missionText } from "../src/missionCopy.ts";
import { missionActivity, missionChangeText, missionDuration, missionReasonText, missionRowMeta, missionTone, missionUsageText } from "../src/missionRowText.ts";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

test("the Agents copy is complete in both languages and uses the glossary", () => {
  const en = missionText("en");
  const zh = missionText("zh");
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort());
  assert.equal(en.newPlan, "New mission");
  assert.equal(zh.newPlan, "新建任务");
  assert.equal(zh.plans, "任务");
  for (const [key, value] of Object.entries(zh)) assert.doesNotMatch(value, /代理任务|Codex|AppContainer/, `zh ${key}`);
  for (const [key, value] of Object.entries(en)) assert.doesNotMatch(value, /Codex|AppContainer|\bchecked? ?out\b|checkout/i, `en ${key}`);
  for (const [key, value] of Object.entries(zh)) {
    if (/^(plannerHint|executorHint|reviewerHint|emptyBody|nextAnswer|details)$/.test(key)) assert.match(value, /[一-鿿]/, `zh ${key} is Chinese`);
  }
  assert.equal(en.cancelled, "Canceled", "US spelling");
  assert.equal(en.cancelling, "Canceling", "US spelling");
});

test("English copy in the settings and Agents areas uses US spelling", () => {
  const files = ["src/settings/catalog.ts", "src/settings/FirstRun.tsx", "src/settings/pages/ModelsPage.tsx", "src/settings/pages/AgentPage.tsx", "src/settings/pages/AboutPage.tsx",
    "src/settings/pages/AppearancePage.tsx", "src/settings/pages/CustomThemeBuilder.tsx", "src/settings/controls/ColorSwatches.tsx", "src/safetyCopy.ts", "src/missionCopy.ts",
    "src/workbenchWorkflowCopy.ts", "src/automationPanelCopy.ts", "src/WorkbenchSafetySettings.tsx"];
  const british = /[:?]\s*"[^"\n]*\b(colour|Colour|licence|Licence|summaris\w+|customis\w+|behaviour|Cancelled|Cancelling|catalogue|organis\w+)\b/;
  for (const file of files) {
    for (const line of read(file).split("\n")) {
      if (/keywords:|className=|class=/.test(line)) continue;
      assert.doesNotMatch(line, british, `${file}: ${line.trim().slice(0, 100)}`);
    }
  }
});

test("no engineering words in the settings and safety copy a person reads", () => {
  const files = ["src/settings/catalog.ts", "src/settings/FirstRun.tsx", "src/settings/pages/AgentPage.tsx", "src/settings/pages/AboutPage.tsx", "src/settings/pages/ModelsPage.tsx",
    "src/WorkbenchSafetySettings.tsx", "src/missionCopy.ts"];
  for (const file of files) {
    for (const line of read(file).split("\n")) {
      if (/^\s*(\/\/|\*|\/\*)|keywords:/.test(line)) continue;
      assert.doesNotMatch(line, /update feed|AppContainer|telemetry|Local credential|本机凭据/i, `${file}: ${line.trim().slice(0, 100)}`);
    }
  }
});

test("a task row reads as state, time and next step, in words", () => {
  const en = missionText("en");
  const zh = missionText("zh");
  assert.deepEqual(missionRowMeta({ text: en, locale: "en", state: "running", elapsed: 5_000, activeTool: "read" }), { label: "Running", time: "5 s", next: "Reading files" });
  assert.deepEqual(missionRowMeta({ text: en, locale: "en", state: "running", elapsed: 125_000, activeTool: "apply_patch" }), { label: "Running", time: "2 min 5 s", next: "Editing files" });
  assert.deepEqual(missionRowMeta({ text: en, locale: "en", state: "awaiting_input", elapsed: 9_000 }), { label: "Needs input", time: "9 s", next: "Answer to continue" });
  assert.deepEqual(missionRowMeta({ text: en, locale: "en", state: "queued", wait: { kind: "slots", busy: 3, limit: 3 } }),
    { label: "Queued", time: "", next: "Waiting for a free worker · 3 of 3 busy" });
  assert.deepEqual(missionRowMeta({ text: en, locale: "en", state: "completed", elapsed: 4_000, result: { changes: [{ path: "a", status: "added", sha256: null }] } }),
    { label: "Done", time: "4 s", next: "Changed 1 file" });
  assert.deepEqual(missionRowMeta({ text: zh, locale: "zh", state: "failed", elapsed: 3_000, reason: "worker-failed" }), { label: "失败", time: "3 秒", next: "执行者因出错而停止。" });
  assert.equal(missionRowMeta({ text: en, locale: "en", state: "cancelled" }).label, "Canceled");
});

test("tool ids and reason codes never reach the row", () => {
  const en = missionText("en");
  for (const tool of ["publish_artifact", "request_decision", "finish_task", "ls", "bash", "grep", "some_unknown_tool"]) {
    const text = missionActivity(en, "en", tool);
    assert.ok(text && !/_/.test(text) && text !== tool, `${tool} becomes words (${text})`);
  }
  assert.equal(missionActivity(en, "en", undefined), "");
  assert.equal(missionReasonText(en, "no-final-response"), "The worker ended without a final answer.");
  assert.equal(missionReasonText(en, "a-code-this-build-does-not-know"), "", "an unknown code stays out of the UI");
  assert.equal(missionChangeText(en, { changes: [] }), "No files changed");
  assert.equal(missionChangeText(en, { changes: [{}, {}, {}] }), "Changed 3 files");
  assert.equal(missionUsageText(en, { toolCalls: 1, turns: 2, tokens: { input: 5, output: 5 } }, "10 tokens"), "1 tool call · 2 turns · 10 tokens");
});

test("durations are human and the tones cover every state", () => {
  const en = missionText("en");
  assert.equal(missionDuration(en, 0), "0 s");
  assert.equal(missionDuration(en, 59_900), "59 s");
  assert.equal(missionDuration(en, 3_725_000), "1 h 2 min");
  assert.equal(missionDuration(en, -1), "");
  assert.deepEqual(["running", "starting", "awaiting_input", "completed", "failed", "blocked", "interrupted", "queued", "cancelled"].map(missionTone),
    ["running", "running", "wait", "done", "fail", "fail", "fail", "idle", "idle"]);
});

test("the Agents rows and dialog are built on the kit, with no per-page variants", () => {
  const css = read("src/mission.css");
  assert.doesNotMatch(css, /backdrop-filter|#[0-9a-f]{3,8}\b/i, "tokens only");
  assert.doesNotMatch(css, /font:\s*1[01]px|font-size:\s*(9|10|11)px/, "12 px minimum");
  assert.doesNotMatch(css, /(padding|margin|gap|inset)[^;{}]*\b(3|5|7|9|10|11|13)px\b/, "mission CSS stays on the 4 px grid (2 and 6 come from tokens)");
  const row = read("src/MissionDeck.tsx");
  assert.match(row, /wb-row wb-selectable/, "rows use the kit row and selection mark");
  assert.doesNotMatch(read("src/WorkbenchMissions.tsx"), /<select\b/, "no native select in the New mission dialog");
  assert.doesNotMatch(read("src/MissionControl.tsx") + read("src/WorkbenchMissions.tsx") + row, /wb-mission-assignment|wb-mission-telemetry|<code>\{[^}]*(Tool|tool|taskKey)/, "no raw ids on the page");
});
