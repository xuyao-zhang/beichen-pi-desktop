import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { generatePalette, importTheme } from "../src/settings/themeBuilder.ts";
import { DEFAULT_PREFERENCES } from "../src/settings/preferences.ts";
import { sanitizePreferences } from "../src/settings/preferenceSchema.ts";

// Round 7, settings and Agents.

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const { mode, tokens } = generatePalette({ base: "#1c1c1b", accent: "#3b6fd8", contrast: 60 });

test("an imported theme always gets a label of 1 to 60 characters", () => {
  for (const id of ["x".repeat(100), "", undefined]) {
    const result = importTheme(JSON.stringify({ id, mode, tokens }), []);
    assert.ok("theme" in result);
    assert.ok(result.theme.label.length >= 1 && result.theme.label.length <= 60, `label ${JSON.stringify(result.theme.label)}`);
    assert.match(result.theme.id, /^custom:[a-z0-9][a-z0-9-]{0,63}$/);
  }
});

test("one invalid saved theme does not drop the valid ones, and a dangling theme id falls back", () => {
  const good = { id: "custom:night", label: "Night", mode, tokens };
  const bad = { id: "custom:bad", label: "", mode, tokens };
  const result = sanitizePreferences({ ...DEFAULT_PREFERENCES, "keyboard.overrides": {}, "appearance.customThemes": [good, bad],
    "appearance.theme": "custom:bad" });
  assert.deepEqual(result["appearance.customThemes"].map((theme) => theme.id), ["custom:night"]);
  assert.equal(result["appearance.theme"], DEFAULT_PREFERENCES["appearance.theme"]);
  const kept = sanitizePreferences({ ...DEFAULT_PREFERENCES, "keyboard.overrides": {}, "appearance.customThemes": [good, bad], "appearance.theme": "custom:night" });
  assert.equal(kept["appearance.theme"], "custom:night");
});

test("the settings dialog takes no focus outline and lines up with the title-bar brand cell", () => {
  const css = read("src/settings/settings.css");
  assert.match(css, /\.wb-settings-layer \.wb-settings:focus-visible \{ outline: none; \}/);
  assert.match(css, /\[tabindex\]:not\(\[tabindex="-1"\]\)\):focus-visible/, "a tabindex=-1 root is not given the focus ring");
  assert.match(css, /grid-template-columns: var\(--wb-navigation-width, var\(--wb-sidebar-width, 248px\)\) minmax\(0, 1fr\)/);
  assert.doesNotMatch(css, /grid-template-columns: 220px/);
});

test("the Automations copy keeps jobs and missions apart in Chinese and shows no Git ref", () => {
  const copy = read("src/automationPanelCopy.ts");
  const zh = copy.slice(copy.indexOf("zh: {"), copy.indexOf("  en: {"));
  assert.match(zh, /create: "新建定时任务"/);
  assert.match(zh, /edit: "编辑定时任务"/);
  assert.match(zh, /save: "保存定时任务"/);
  assert.doesNotMatch(zh, /(?<![定时])任务/, "every job in the zh Automations copy is a 定时任务");
  assert.match(zh, /executor: "执行者"/);
  const panel = read("src/AutomationPanel.tsx");
  assert.doesNotMatch(panel, /<code>\{job\.triggers\.gitRef\}<\/code>/);
  assert.match(panel, /refLabel\(job\.triggers\.gitRef/);
});

test("icon-only close buttons are named, and the first run cannot continue before a choice", () => {
  assert.match(read("src/settings/pages/CustomApiManager.tsx"), /className="wb-icon-btn" aria-label=\{t\("cancel"\)\}/);
  assert.match(read("src/settings/FirstRun.tsx"), /disabled=\{choosing\}/);
});
