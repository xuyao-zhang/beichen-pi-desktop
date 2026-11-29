import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_PREFERENCES, accentTokens, appearanceAttributes, contrastRatio, parseStoredPreferences, resolveTheme, serializePreferences,
} from "../src/settings/preferences.ts";
import { isValidPreference, parsePreferences } from "../src/settings/preferenceSchema.ts";

test("missing or damaged preferences fall back to the defaults", () => {
  assert.deepEqual(parsePreferences(null), { ...DEFAULT_PREFERENCES, "keyboard.overrides": {} });
  assert.deepEqual(parsePreferences("{not json"), { ...DEFAULT_PREFERENCES, "keyboard.overrides": {} });
  assert.deepEqual(parsePreferences("[1,2]"), { ...DEFAULT_PREFERENCES, "keyboard.overrides": {} });
});

test("each invalid value falls back on its own and valid neighbours are kept", () => {
  const prefs = parsePreferences(JSON.stringify({
    "appearance.uiFontSize": 99, "appearance.density": "spacious", "appearance.accent": "red",
    "appearance.uiFont": "Evil; } body { display:none", "general.locale": "en", "unknown.key": 1,
  }));
  assert.equal(prefs["appearance.uiFontSize"], 13);
  assert.equal(prefs["appearance.density"], "spacious");
  assert.equal(prefs["appearance.accent"], "");
  assert.equal(prefs["appearance.uiFont"], "");
  assert.equal(prefs["general.locale"], "en");
  assert.equal("unknown.key" in prefs, false);
});

test("first run migrates the legacy theme and locale keys", () => {
  const prefs = parsePreferences(null, { theme: "cream", locale: "en" });
  // The workbench light tone of older builds ("cream") is Paper now; "cream" is the Creamy Cozy art theme.
  assert.equal(prefs["appearance.theme"], "paper");
  assert.equal(prefs["general.locale"], "en");
  assert.equal(parsePreferences(null, { theme: "ink" })["appearance.theme"], "ink");
  assert.equal(parsePreferences(JSON.stringify({ "appearance.theme": "cream" }))["appearance.theme"], "cream", "a saved choice is kept");
  // With no stored locale the first run follows the system language.
  assert.equal(parsePreferences(null, { systemLocale: "en-US" })["general.locale"], "en");
  assert.equal(parsePreferences(null, { systemLocale: "zh-CN" })["general.locale"], "zh");
  assert.equal(parsePreferences(null, { locale: "zh", systemLocale: "en-US" })["general.locale"], "zh");
  assert.equal(parsePreferences("{}", { systemLocale: "en-US" })["general.locale"], "zh", "an existing record keeps its locale");
  // Once the new record exists the legacy keys are ignored.
  assert.equal(parsePreferences("{}", { theme: "cream", locale: "en" })["appearance.theme"], "codex");
});

test("only changed values are stored, so new defaults reach people who never changed them", () => {
  const prefs = { ...DEFAULT_PREFERENCES, "appearance.density": "compact" };
  assert.deepEqual(JSON.parse(serializePreferences(prefs)), { "appearance.density": "compact" });
  assert.deepEqual(parsePreferences(serializePreferences(prefs))["appearance.density"], "compact");
});

test("plugin theme ids and keyboard overrides are validated", () => {
  assert.equal(isValidPreference("appearance.theme", "plugin:night-ink/night"), true);
  assert.equal(isValidPreference("appearance.theme", "plugin:../x/y"), false);
  // Overrides are recorded chords (key + layout-independent code), or null to unbind.
  assert.equal(isValidPreference("keyboard.overrides", { "command-center": { key: "p", code: "KeyP", mod: true }, "side-chat": null }), true);
  assert.equal(isValidPreference("keyboard.overrides", { "command-center": "Ctrl+P" }), false, "chord text is not a stored chord");
  assert.equal(isValidPreference("keyboard.overrides", { "bad key!": { key: "p", mod: true } }), false);
  assert.equal(isValidPreference("keyboard.overrides", { terminal: { mod: true } }), false, "a chord needs a key or a code");
  assert.equal(isValidPreference("keyboard.overrides", { terminal: { key: "p", mod: "yes" } }), false);
  assert.equal(isValidPreference("keyboard.overrides", { terminal: { key: "p", code: "Key P" } }), false);
  assert.equal(isValidPreference("keyboard.overrides", { terminal: { key: "p", extra: 1 } }), false);
  assert.deepEqual(parsePreferences(JSON.stringify({ "keyboard.overrides": { terminal: "Ctrl+J" } }))["keyboard.overrides"], {},
    "an invalid record falls back to no overrides");
});

test("following the system picks the light or dark theme", () => {
  const prefs = { ...DEFAULT_PREFERENCES, "appearance.followSystem": true, "appearance.lightTheme": "ink", "appearance.darkTheme": "midnight" };
  assert.equal(resolveTheme(prefs, true), "midnight");
  assert.equal(resolveTheme(prefs, false), "ink");
  assert.equal(resolveTheme(DEFAULT_PREFERENCES, false), "codex");
});

test("a picked accent gets readable text and the font, size and width reach the shell", () => {
  for (const accent of ["#d97757", "#2f55d4", "#f5d90a", "#101010"]) {
    const tokens = accentTokens(accent, true);
    assert.ok(contrastRatio(tokens["--wb-accent"], tokens["--wb-accent-text"]) >= 4.5, accent);
    assert.equal(tokens["--wb-accent-ink"], tokens["--wb-accent-text"], "the legacy accent-ink token follows");
  }
  const attributes = appearanceAttributes({ ...DEFAULT_PREFERENCES, "appearance.uiFont": "MiSans", "appearance.uiFontSize": 15,
    "appearance.transcriptWidth": "wide", "appearance.motion": "system", "appearance.accent": "#2f55d4" }, false, true);
  assert.match(attributes.style["--wb-font-ui"], /^MiSans, "Segoe UI Variable Text"/);
  assert.equal(attributes.style["--wb-font-size-ui"], "15px");
  assert.equal(attributes.style["--wb-font-size-body"], "16px", "whole pixels only");
  assert.equal(attributes.style["--wb-line-height-body"], "1.7");
  assert.equal(attributes.style["--wb-transcript-width"], "960px");
  assert.equal(attributes.style["--wb-accent"], "#2f55d4");
  assert.equal(attributes["data-motion"], "reduce");
  assert.equal(attributes["data-theme-dark"], "true");
});

test("the round-4 keys have defaults and validators", () => {
  assert.equal(DEFAULT_PREFERENCES["appearance.lightTheme"], "paper");
  assert.equal(DEFAULT_PREFERENCES["interface.inspectorAutoOpen"], false, "the inspector stays closed unless the Pro preset turns this on");
  assert.equal(DEFAULT_PREFERENCES["general.followUp"], "steer");
  assert.equal(DEFAULT_PREFERENCES["general.preventSleep"], false);
  assert.equal(DEFAULT_PREFERENCES["appearance.contrast"], 50);
  assert.equal(DEFAULT_PREFERENCES["appearance.zoom"], 0);
  assert.equal(DEFAULT_PREFERENCES["interface.inspectorSide"], "end");
  for (const [key, good, bad] of [["general.followUp", "queue", "later"], ["general.preventSleep", true, "yes"], ["appearance.contrast", 100, 101],
    ["appearance.zoom", -3, 5], ["interface.inspectorSide", "start", "left"], ["appearance.theme", "paper", "papyrus"],
    ["appearance.theme", "custom:my-theme", "custom:../x"]]) {
    assert.equal(isValidPreference(key, good), true, key + " " + good);
    assert.equal(isValidPreference(key, bad), false, key + " " + bad);
  }
});

test("custom themes are validated and applied with their own tokens and mode", () => {
  const theme = { id: "custom:dusk", label: "Dusk", mode: "light", tokens: { "--wb-canvas": "#faf9f7", "--wb-text": "#1f1e1c", "--wb-accent": "#b4532f" } };
  assert.equal(isValidPreference("appearance.customThemes", [theme]), true);
  for (const bad of [{ ...theme, id: "dusk" }, { ...theme, mode: "dim" }, { ...theme, tokens: { "--wb-canvas": "url(x)" } },
    { ...theme, tokens: { color: "#fff" } }, { ...theme, tokens: { "--wb-canvas": "var(--x)" } }, { ...theme, label: "" }]) {
    assert.equal(isValidPreference("appearance.customThemes", [bad]), false, JSON.stringify(bad));
  }
  const attributes = appearanceAttributes({ ...DEFAULT_PREFERENCES, "appearance.customThemes": [theme], "appearance.theme": "custom:dusk" }, true, false);
  assert.equal(attributes.style["--wb-canvas"], "#faf9f7");
  assert.equal(attributes["data-theme-dark"], "false");
});
