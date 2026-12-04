import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { BYPASS_SHORT, safetyCopy, safetyStatement } from "../src/safetyCopy.ts";
import { PROFILE_ORDER, profileCopy } from "../src/settings/profileCopy.ts";
import { BUILTIN_THEMES } from "../src/settings/themes.ts";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const require = createRequire(import.meta.url);

function walk(directory, extensions, found = []) {
  for (const entry of fs.readdirSync(path.join(root, directory), { withFileTypes: true })) {
    const relative = `${directory}/${entry.name}`;
    if (entry.isDirectory()) { if (!["node_modules", "dist"].includes(entry.name)) walk(relative, extensions, found); }
    else if (extensions.some((extension) => entry.name.endsWith(extension))) found.push(relative);
  }
  return found;
}

test("the safety statement is the one text used by the notice, first run and Permissions & safety", () => {
  // The three surfaces import safetyCopy; none carries its own sentence about the sandbox.
  const notice = read("src/app/AppModals.tsx");
  assert.match(notice, /from "\.\.\/safetyCopy"/);
  assert.match(notice, /safetyStatement\(locale\)/);
  const firstRun = read("src/settings/FirstRun.tsx");
  assert.match(firstRun, /safetyCopy\(props\.locale\)\.folder/);
  assert.doesNotMatch(firstRun, /reads and writes files only in this folder|只在这个文件夹里读写文件/);
  const page = read("src/settings/pages/AgentPage.tsx");
  assert.match(page, /safetyStatement\(locale\)/);
  // The permission menu's bypass hint is the short form of the same statement.
  const menu = read("src/permissionModeCopy.ts");
  assert.match(menu, /BYPASS_SHORT\.en/);
  assert.match(menu, /BYPASS_SHORT\.zh/);
  for (const locale of ["en", "zh"]) {
    const statement = safetyStatement(locale);
    assert.equal(statement.length, 3);
    for (const sentence of statement) assert.ok(sentence.trim().length > 40, `${locale} sentence`);
    assert.equal(safetyCopy(locale).bypassShort, BYPASS_SHORT[locale]);
  }
  assert.doesNotMatch(safetyStatement("en").join(" ").replaceAll("北辰 Pi", ""), /[一-鿿]/);
  assert.doesNotMatch(safetyStatement("zh").join(""), /Worktree|worktree|sandbox/);
});

test("no copy still calls the app 'not a security sandbox' or promises the old Worktree-only sentence", () => {
  const files = [...walk("src", [".ts", ".tsx"]), ...walk("electron", [".cjs"]), ...walk("docs", [".md"]), "README.md", "SECURITY.md", "PRIVACY.md"]
    .filter((file) => !file.startsWith("docs/design/") && !file.endsWith("INTEGRATION_HANDOFF.md"));
  for (const file of files) {
    const text = read(file);
    assert.doesNotMatch(text, /not a security sandbox/i, `${file} says it is not a security sandbox`);
    assert.doesNotMatch(text, /still blocks writes outside/i, `${file} keeps the old bypass sentence`);
    assert.doesNotMatch(text, /不是安全沙箱|并非安全沙箱/, `${file} says it is not a security sandbox`);
  }
});

test("the security notice, SECURITY.md and both user guides carry the same statement as the app", () => {
  const en = safetyStatement("en");
  const zh = safetyStatement("zh");
  for (const sentence of en) { assert.ok(read("SECURITY.md").includes(sentence), "SECURITY.md"); assert.ok(read("docs/USER_GUIDE_EN.md").includes(sentence), "English guide"); }
  for (const sentence of zh) assert.ok(read("docs/北辰Pi使用说明.md").includes(sentence), "Chinese guide");
});

test("response profiles: plain names in both languages, none in capitals, the same in the app and the settings pages", () => {
  const { PROFILES } = require("../electron/prompts.cjs");
  assert.deepEqual(Object.keys(PROFILES).sort(), [...PROFILE_ORDER].sort());
  for (const id of PROFILE_ORDER) {
    const profile = PROFILES[id];
    for (const locale of ["en", "zh"]) {
      assert.ok(profile.labels?.[locale]?.trim(), `${id} label (${locale})`);
      assert.ok(profile.subtitles?.[locale]?.trim(), `${id} subtitle (${locale})`);
      assert.doesNotMatch(profile.labels[locale], /[A-Z]{4,}/, `${id} label ${profile.labels[locale]} is a shouted name`);
      assert.doesNotMatch(profile.subtitles[locale], /[A-Z]{4,}|Codex|Pi Codex/, `${id} subtitle`);
      assert.equal(profileCopy(id, locale).name, profile.labels[locale], `${id} name matches in ${locale}`);
    }
    assert.doesNotMatch(profile.labels.en, /[一-鿿]/);
    assert.match(profile.labels.zh, /[一-鿿]/);
    assert.equal(profile.label, profile.labels.en);
  }
});

test("each theme has one name in the gallery, the user guides and the tests", () => {
  const names = { codex: "Obsidian", paper: "Paper", cream: "Creamy Cozy", ink: "Ink Wash", wuxia: "Wuxia", nekomimi: "Gentle Nekomimi", midnight: "Midnight Glass", cyber: "Cyber Tech" };
  for (const theme of BUILTIN_THEMES) assert.equal(theme.label.en, names[theme.id], theme.id);
  const guide = read("docs/USER_GUIDE_EN.md");
  for (const stale of ["Wuxia Swordsman", "Gentle Catgirl", "Minimal Codex", "Cream Comfort"]) assert.ok(!guide.includes(stale), `the guide still says ${stale}`);
  for (const name of ["Ink Wash", "Wuxia", "Gentle Nekomimi", "Midnight Glass", "Cyber Tech"]) assert.ok(guide.includes(name), `the guide names ${name}`);
  const readme = read("README.md");
  for (const stale of ["Wuxia Swordsman", "Minimal Codex", "Cream Comfort"]) assert.ok(!readme.includes(stale), `README still says ${stale}`);
});

test("owned settings, customize and plugin zh UI copy uses unified 检视器 / 侧边问答 glossary and preserves Author: 北辰", () => {
  const about = read("src/settings/pages/AboutPage.tsx");
  assert.match(about, /id="about\.author"[^>]*关注 B 站的北辰捡垃圾。[^>]*Follow 北辰捡垃圾 on Bilibili\./);
  const ownedFiles = [
    ...walk("src/settings", [".ts", ".tsx"]).filter((file) => !file.endsWith("FirstRun.tsx") && !file.endsWith("catalog.ts")),
    ...walk("src/customize", [".ts", ".tsx"]),
    ...walk("src/plugins", [".ts", ".tsx"]),
    "src/sandboxToolsCopy.ts",
  ];
  for (const file of ownedFiles) {
    const text = read(file);
    assert.doesNotMatch(text, /检查器/, `${file} uses unified 检视器 instead of 检查器`);
    assert.doesNotMatch(text, /侧聊/, `${file} uses unified 侧边问答 instead of 侧聊`);
  }
  const catalog = read("src/settings/catalog.ts");
  for (const match of catalog.matchAll(/(?:label|description):\s*c\("([^"]*)"/g)) {
    assert.doesNotMatch(match[1], /检查器|侧聊|Agent|Web 工具/, `catalog zh copy "${match[1]}" uses unified zh glossary`);
  }
});
