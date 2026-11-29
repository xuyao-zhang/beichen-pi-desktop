import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_PREFERENCES, accentTokens, appearanceAttributes, contrastRatio, isValidPreference, parsePreferences,
  resolveTheme, serializePreferences,
} from "../src/settings/preferences.ts";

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
  assert.equal(prefs["appearance.theme"], "cream");
  assert.equal(prefs["general.locale"], "en");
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
  assert.equal(isValidPreference("keyboard.overrides", { "command-center": "Ctrl+P" }), true);
  assert.equal(isValidPreference("keyboard.overrides", { "bad key!": "Ctrl+P" }), false);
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
  }
  const attributes = appearanceAttributes({ ...DEFAULT_PREFERENCES, "appearance.uiFont": "MiSans", "appearance.uiFontSize": 15,
    "appearance.transcriptWidth": "wide", "appearance.motion": "system", "appearance.accent": "#2f55d4" }, false, true);
  assert.match(attributes.style["--wb-font-ui"], /^MiSans, "Segoe UI Variable Text"/);
  assert.equal(attributes.style["--wb-font-size-ui"], "15px");
  assert.equal(attributes.style["--wb-font-size-body"], "16.5px");
  assert.equal(attributes.style["--wb-transcript-width"], "960px");
  assert.equal(attributes.style["--wb-accent"], "#2f55d4");
  assert.equal(attributes["data-motion"], "reduce");
  assert.equal(attributes["data-theme-dark"], "true");
});
