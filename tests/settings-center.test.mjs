import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { PAGE_COPY, resolveSettingsTab, searchSettings, SETTINGS_CATALOG, SETTINGS_PAGES } from "../src/settings/catalog.ts";
import { auditPalette, exportTheme, generatePalette, hexToOklch, importTheme, oklchToHex, safeAccent } from "../src/settings/themeBuilder.ts";
import { contrastRatio } from "../src/settings/preferences.ts";
import { sendKeyHint, withSendKeyHint } from "../src/settings/sendKey.ts";
import { PROFILE_ORDER, profileCopy } from "../src/settings/profileCopy.ts";
import { BUILTIN_THEMES } from "../src/settings/themes.ts";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const pages = path.join(root, "src", "settings", "pages");

test("every catalog entry is rendered by its page, and every row a page renders is in the catalog (so search finds it)", () => {
  const sources = Object.fromEntries(fs.readdirSync(pages).filter((name) => name.endsWith(".tsx"))
    .map((name) => [name, fs.readFileSync(path.join(pages, name), "utf8")]));
  const all = Object.values(sources).join("\n");
  for (const entry of SETTINGS_CATALOG) {
    if (entry.id === "plugins.manager" || entry.id === "plugins.commands" || entry.id === "keyboard.shortcuts") continue;
    assert.match(all, new RegExp(`id="${entry.id.replace(/\./g, "\\.")}"|data-setting="${entry.id.replace(/\./g, "\\.")}"`), `${entry.id} is rendered`);
  }
  const ids = new Set(SETTINGS_CATALOG.map((entry) => entry.id));
  for (const match of all.matchAll(/<SettingRow[^>]*\bid="([a-z.A-Z-]+)"/g)) assert.ok(ids.has(match[1]), `${match[1]} is in the catalog`);
  for (const entry of SETTINGS_CATALOG) {
    assert.ok(entry.label.zh && entry.label.en, `${entry.id} label in both languages`);
    assert.equal(Boolean(entry.description?.zh), Boolean(entry.description?.en), `${entry.id} description in both languages`);
    assert.doesNotMatch(entry.label.en, /[一-鿿]/, `${entry.id} English label has no Chinese`);
    assert.doesNotMatch(`${entry.label.en} ${entry.description?.en ?? ""}`, /\b(Codex|ChatGPT|Claude|RPC|telemetry)\b/, `${entry.id} has no vendor or engineering words`);
    assert.doesNotMatch(entry.label.en, /^[A-Z ]{4,}$/, `${entry.id} is not ALL CAPS`);
  }
  for (const page of SETTINGS_PAGES) assert.ok(PAGE_COPY[page].title.zh && PAGE_COPY[page].title.en);
});

test("search matches labels, descriptions and keywords in both languages, best first", () => {
  assert.equal(searchSettings("font")[0].id, "appearance.uiFont");
  assert.equal(searchSettings("字号")[0].page, "appearance");
  assert.ok(searchSettings("字体").some((entry) => entry.id === "appearance.codeFont"));
  assert.equal(searchSettings("send")[0].id, "general.sendKey");
  assert.ok(searchSettings("sandbox").some((entry) => entry.id === "agent.safety"));
  assert.ok(searchSettings("深色").some((entry) => entry.id === "appearance.theme"));
  assert.deepEqual(searchSettings("   "), []);
  assert.deepEqual(searchSettings("zzzz-nothing"), []);
});

test("old tab ids keep working as aliases of the new pages", () => {
  assert.deepEqual(resolveSettingsTab("performance"), { page: "models", anchor: "models.profile" });
  assert.deepEqual(resolveSettingsTab("context"), { page: "agent", anchor: "agent.contextPolicy" });
  assert.deepEqual(resolveSettingsTab("safety"), { page: "agent", anchor: "agent.controls" });
  assert.deepEqual(resolveSettingsTab("web"), { page: "agent", anchor: "agent.web" });
  assert.deepEqual(resolveSettingsTab("guide"), { page: "about", anchor: "about.guide" });
  assert.deepEqual(resolveSettingsTab("appearance"), { page: "appearance" });
  assert.deepEqual(resolveSettingsTab("unknown"), { page: "general" });
});

test("the theme builder always produces text at 4.5:1 and input borders at 3:1", () => {
  const bases = ["#1c1c1b", "#faf9f6", "#102030", "#f0e0ff", "#808080", "#000000", "#ffffff", "#3a2f5f", "#7a1f1f", "#d8f0d0"];
  const accents = ["#d97757", "#ffff00", "#0000ff", "#222222", "#ffffff", "#00ff88"];
  for (const base of bases) for (const accent of accents) for (const contrast of [0, 50, 100]) for (const mode of [undefined, "light", "dark"]) {
    const palette = generatePalette({ base, accent, contrast, mode });
    assert.deepEqual(auditPalette(palette.tokens), [], `${base} ${accent} ${contrast} ${mode}`);
    assert.ok(contrastRatio(palette.tokens["--wb-accent"], palette.tokens["--wb-canvas"]) >= 3, `accent on canvas ${base} ${accent}`);
    if (mode) assert.equal(palette.mode, mode);
  }
  assert.equal(oklchToHex(hexToOklch("#d97757")), "#d97757", "OKLCH round-trips");
  assert.equal(safeAccent("#d97757", "#1c1c1b", true), "#d97757", "a readable accent is kept");
  const adjusted = safeAccent("#ffff00", "#faf9f7", false);
  assert.ok(contrastRatio(adjusted, "#faf9f7") >= 3, "a pale accent on paper is darkened until it reads");
});

test("builder themes export as a plugin theme snippet and import back; unsafe imports are refused", () => {
  const { mode, tokens } = generatePalette({ base: "#1c1c1b", accent: "#3b6fd8", contrast: 60 });
  const theme = { id: "custom:night", label: "Night", mode, tokens };
  const snippet = JSON.parse(exportTheme(theme));
  assert.equal(snippet.contributes.themes[0].id, "night");
  const back = importTheme(exportTheme(theme), [theme]);
  assert.ok("theme" in back);
  assert.equal(back.theme.id, "custom:night-2", "an imported copy gets its own id");
  assert.deepEqual(back.theme.tokens, tokens);
  assert.deepEqual(importTheme("{nope", []), { error: "json" });
  assert.deepEqual(importTheme(JSON.stringify({ mode: "dark" }), []), { error: "shape" });
  assert.equal(importTheme(JSON.stringify({ mode: "dark", tokens: { ...tokens, "--wb-canvas": "url(x)" } }), []).error, "token");
  assert.equal(importTheme(JSON.stringify({ mode: "dark", tokens: { ...tokens, "--wb-good": "#00ff00" } }), []).error, "token", "status colours are not themeable");
  assert.equal(importTheme(JSON.stringify({ mode: "dark", tokens: { ...tokens, "--wb-meta": "#222222" } }), []).error, "contrast");
});

test("send key hint, response profile names and theme names follow the copy rules", () => {
  assert.equal(sendKeyHint("en", "enter"), "");
  assert.equal(withSendKeyHint("Describe a task", "en", "mod-enter"), "Describe a task · Ctrl+Enter to send");
  assert.equal(withSendKeyHint("描述任务", "zh", "mod-enter", true), "描述任务 · ⌘↩ 发送");
  assert.equal(withSendKeyHint(undefined, "en", "mod-enter"), undefined);
  assert.deepEqual(PROFILE_ORDER.map((id) => profileCopy(id, "en").name),
    ["Balanced", "Thorough", "Fast", "Quiet", "Quiet + summarized reasoning", "Quiet + drop old reasoning"]);
  assert.equal(profileCopy("codex", "zh").name, "均衡");
  assert.deepEqual(BUILTIN_THEMES.filter((theme) => !theme.art).map((theme) => theme.id), ["codex", "paper"], "neutral themes first");
  assert.equal(BUILTIN_THEMES.find((theme) => theme.id === "codex").label.en, "Obsidian");
  assert.equal(BUILTIN_THEMES.find((theme) => theme.id === "cream").label.en, "Creamy Cozy");
});

test("the About author row stays findable by the channel name", () => {
  const entry = SETTINGS_CATALOG.find((item) => item.id === "about.author");
  assert.equal(entry.keywords, "author bilibili b站 作者");
  assert.ok(searchSettings("bilibili").some((hit) => hit.id === "about.author"));
});
