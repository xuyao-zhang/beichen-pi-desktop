import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { scheduleText } from "../src/automationPanelState.ts";
import { automationCopy } from "../src/automationPanelCopy.ts";
import { sandboxToolsCopy } from "../src/sandboxToolsCopy.ts";
import { isUsableProvider, partitionProviders } from "../src/settings/providerFilter.ts";
import { LAYOUT_PRESETS, matchingPreset, PRESET_COPY } from "../src/settings/layoutPresets.ts";
import { DEFAULT_PREFERENCES, LAYOUT_PRESET_IDS } from "../src/settings/preferences.ts";
import { isValidPreference, parsePreferences } from "../src/settings/preferenceSchema.ts";
import { searchSettings, SETTINGS_CATALOG } from "../src/settings/catalog.ts";
import { SHORTCUT_SEARCH_SYNONYMS, unifyZhGlossary } from "../src/keyboard/keymapTable.ts";

const copyOf = (locale) => automationCopy(locale);

test("a schedule is described in words, in both languages", () => {
  const en = copyOf("en"), zh = copyOf("zh");
  assert.equal(scheduleText(en, { kind: "calendar", timeZone: "UTC", minuteOfDay: 9 * 60 }), "Daily at 09:00");
  assert.equal(scheduleText(en, { kind: "calendar", timeZone: "UTC", minuteOfDay: 9 * 60 + 5, weekdays: [1, 3] }), "Mon, Wed at 09:05");
  assert.equal(scheduleText(en, { kind: "interval", everyMinutes: 30 }), "Every 30 min");
  assert.equal(scheduleText(zh, { kind: "calendar", timeZone: "UTC", minuteOfDay: 540, weekdays: [1, 3] }), "一、三 09:00");
  assert.equal(scheduleText(zh, { kind: "interval", everyMinutes: 30 }), "每 30 分钟");
});

test("the sandbox tools explanation is said once, above the list, in both languages", () => {
  assert.match(sandboxToolsCopy.en.legend, /never write/);
  assert.match(sandboxToolsCopy.zh.legend, /[一-鿿]/);
  const source = fs.readFileSync(new URL("../src/WorkbenchSandboxTools.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(source, /text\.consequence\[item\.state\]/, "no per-row repeat of the consequence");
});

test("the provider choice survives leaving the Models page and the Connect button never signs in to a hidden default", () => {
  const page = fs.readFileSync(new URL("../src/settings/pages/ModelsPage.tsx", import.meta.url), "utf8");
  assert.match(page, /props\.providerPicked \?\? pickedHere/);
  assert.match(page, /onClick=\{chooseProvider\}/);
  assert.doesNotMatch(page, /data-action="connect-model"[^>]*onClick=\{props\.onConnect\}/);
  const css = fs.readFileSync(new URL("../src/settings/settings.css", import.meta.url), "utf8");
  assert.match(css, /\.wb-provider-list \{ max-height: 332px; overflow-y: auto;/);
});

test("0-model unconnected providers are filtered out of the primary Models picker and folded behind disclosure", () => {
  const sample = [
    { id: "openai", name: "OpenAI", ready: false, modelCount: 38 },
    { id: "radius", name: "Radius", ready: false, modelCount: 0 },
    { id: "custom-connected", name: "Custom", ready: true, modelCount: 0 },
  ];
  assert.equal(isUsableProvider(sample[0]), true);
  assert.equal(isUsableProvider(sample[1]), false);
  assert.equal(isUsableProvider(sample[2]), true);
  const { active, empty } = partitionProviders(sample);
  assert.deepEqual(active.map((p) => p.id), ["openai", "custom-connected"]);
  assert.deepEqual(empty.map((p) => p.id), ["radius"]);
  const page = fs.readFileSync(new URL("../src/settings/pages/ModelsPage.tsx", import.meta.url), "utf8");
  assert.match(page, /partitionProviders/);
  assert.match(page, /wb-empty-providers/);
});

test("P2-1 & P2-9: search fields have a single crisp focus ring (no inner box) and Settings close stays sticky", () => {
  const settingsCss = fs.readFileSync(new URL("../src/settings/settings.css", import.meta.url), "utf8");
  const pluginsCss = fs.readFileSync(new URL("../src/plugins/plugins.css", import.meta.url), "utf8");
  const customizeCss = fs.readFileSync(new URL("../src/customize/customize.css", import.meta.url), "utf8");
  const panel = fs.readFileSync(new URL("../src/app/SettingsPanel.tsx", import.meta.url), "utf8");
  // Contract D: zero inner border/outline/background/shadow on search inputs, single outer :focus-within ring.
  assert.match(settingsCss, /input:not\(\.wb-search-field input\)/);
  assert.match(settingsCss, /\.wb-search-field:focus-within \{ outline: 2px solid var\(--wb-focus\); outline-offset: 2px; \}/);
  assert.match(pluginsCss, /input:not\(\.pl-search input\)/);
  assert.match(pluginsCss, /\.pl-search:focus-within \{ outline: 2px solid var\(--wb-focus\); outline-offset: 2px; \}/);
  assert.match(pluginsCss, /\.pl-manager \.pl-toolbar \.pl-search input[\s\S]*border: 0;[\s\S]*background: transparent;[\s\S]*outline: none; box-shadow: none;/);
  assert.match(customizeCss, /\.cz-page \.cz-section-head \.cz-search input[\s\S]*border: 0;[\s\S]*background: transparent;[\s\S]*outline: none; box-shadow: none;/);
  // Sticky close button in Settings.
  assert.match(panel, /className="wb-settings-topbar"[\s\S]*className="wb-icon-btn wb-settings-close"/);
  assert.match(settingsCss, /\.wb-settings-topbar \{[\s\S]*position: sticky;[\s\S]*top: 0;/);
});

test("P2-3: Chinese and English search synonyms find exact settings and zh glossary is unified", () => {
  for (const term of ["沙盒", "沙箱"]) {
    const hits = searchSettings(term).map((entry) => entry.id);
    assert.ok(hits.includes("agent.safety") && hits.includes("agent.controls"), `"${term}" matches sandbox settings: ${hits}`);
  }
  for (const term of ["侧聊", "侧边问答"]) {
    const hits = searchSettings(term).map((entry) => entry.id);
    assert.ok(hits.includes("keyboard.shortcuts"), `"${term}" matches keyboard shortcuts: ${hits}`);
  }
  for (const term of ["检视器", "检查器"]) {
    const hits = searchSettings(term).map((entry) => entry.id);
    assert.ok(hits.includes("interface.inspectorAutoOpen") && hits.includes("layout.inspectorSide"), `"${term}" matches inspector settings: ${hits}`);
  }
  assert.ok(searchSettings("快捷键").some((entry) => entry.id === "keyboard.shortcuts"));
  assert.ok(searchSettings("恢复会话").some((entry) => entry.id === "general.restoreLastSession"));
  assert.ok(searchSettings("知识工作").some((entry) => entry.id === "layout.preset"));
  assert.equal(unifyZhGlossary("打开侧聊"), "打开侧边问答");
  assert.equal(unifyZhGlossary("显示或隐藏检查器"), "显示或隐藏检视器");
  assert.match(SHORTCUT_SEARCH_SYNONYMS["side-chat"] ?? "", /侧聊.*侧边问答|侧边问答.*侧聊/);
  assert.match(SHORTCUT_SEARCH_SYNONYMS["toggle-inspector"] ?? "", /检视器.*检查器|检查器.*检视器/);
  // About Author row stays intact.
  const author = SETTINGS_CATALOG.find((entry) => entry.id === "about.author");
  assert.equal(author?.label.zh, "作者");
  assert.equal(author?.label.en, "Author");
});

test("P2-12: Customize uses the shared plugin snapshot cache and gates numeric counts on initial load", () => {
  const hook = fs.readFileSync(new URL("../src/plugins/usePlugins.ts", import.meta.url), "utf8");
  const page = fs.readFileSync(new URL("../src/customize/CustomizePage.tsx", import.meta.url), "utf8");
  assert.match(hook, /useSyncExternalStore/);
  assert.match(hook, /export function usePluginSnapshotState/);
  assert.match(page, /usePluginSnapshotState\(\)/);
  assert.match(page, /commands:\s*pluginsLoaded \?/);
});

test("Contract B & B6: general.restoreLastSession preference and Knowledge work layout preset", () => {
  assert.equal(DEFAULT_PREFERENCES["general.restoreLastSession"], true);
  assert.equal(isValidPreference("general.restoreLastSession", true), true);
  assert.equal(isValidPreference("general.restoreLastSession", false), true);
  assert.equal(isValidPreference("general.restoreLastSession", "yes"), false);
  assert.equal(parsePreferences(JSON.stringify({ "general.restoreLastSession": false }))["general.restoreLastSession"], false);
  assert.equal(parsePreferences(JSON.stringify({ "general.restoreLastSession": "bad" }))["general.restoreLastSession"], true);
  const general = fs.readFileSync(new URL("../src/settings/pages/GeneralPage.tsx", import.meta.url), "utf8");
  assert.match(general, /id="general\.restoreLastSession"/);
  assert.match(general, /setRestoreLastSession\?\.\(/);

  // 4th layout preset: Knowledge work / 知识工作.
  assert.deepEqual([...LAYOUT_PRESET_IDS], ["focus", "standard", "pro", "knowledge"]);
  assert.equal(PRESET_COPY.knowledge.zh[0], "知识工作");
  assert.equal(PRESET_COPY.knowledge.en[0], "Knowledge work");
  assert.equal(LAYOUT_PRESETS.knowledge.inspector, true);
  assert.equal(LAYOUT_PRESETS.knowledge.prefs["appearance.transcriptWidth"], "wide");
  assert.equal(LAYOUT_PRESETS.knowledge.prefs["appearance.lineHeight"], "relaxed");
  assert.equal(LAYOUT_PRESETS.knowledge.prefs["interface.inspectorAutoOpen"], true);
  for (const id of LAYOUT_PRESET_IDS) {
    assert.equal(matchingPreset({ ...DEFAULT_PREFERENCES, ...LAYOUT_PRESETS[id].prefs }), id, `preset ${id} matches uniquely`);
  }
});
