import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { parseArenaThinkBlocks } from "../src/arena/arenaThink.ts";
import { computeHudCopy } from "../src/computeHud/computeHudCopy.ts";
import { receiptsCopy } from "../src/receipts/receiptsCopy.ts";
import { searchSettings, SETTINGS_CATALOG } from "../src/settings/catalog.ts";
import { agentStudioCopyOf } from "../src/agents/agentStudioCopy.ts";
import { getSkillDistillCopy } from "../src/skills/skillDistillCopy.ts";
import { memoryCopyOf } from "../src/memory/memoryCopy.ts";
import { ambientCopy } from "../src/ambient/ambientCopy.ts";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

test("1. All 17 native <select> controls replaced with PaneSelect and memory.css has no textarea grip", () => {
  for (const rel of [
    "src/agents/AgentStudioPanel.tsx",
    "src/memory/MemoryPanel.tsx",
    "src/arena/ArenaComposerBar.tsx",
    "src/ambient/QuickChatSettings.tsx",
  ]) {
    const src = read(rel);
    assert.doesNotMatch(src, /<select[\s>]/, `${rel} must not render native <select>`);
    assert.match(src, /PaneSelect/, `${rel} must use design-kit PaneSelect`);
  }
  const memoryCss = read("src/memory/memory.css");
  assert.doesNotMatch(memoryCss, /resize:\s*vertical/, "src/memory/memory.css must not enable vertical textarea grip");
});

test("2. Conflict Diff Modal container fits inside viewport without overflowing .wb-modal", () => {
  const css = read("src/ambient/ambient.css");
  assert.doesNotMatch(css, /min-width:\s*min\(760px/, "amb-conflict-dialog must not force 760px min-width inside narrow .wb-modal");
  assert.match(css, /dialog\.wb-modal:has\(\.amb-conflict-dialog\)/, "outer modal widens cleanly for conflict diff");
  assert.match(css, /\.amb-conflict-dialog\s*\{[^}]*width:\s*100%/, "conflict dialog fills modal container width");
  assert.match(css, /\.amb-conflict-dialog\s*\{[^}]*min-width:\s*0/, "conflict dialog allows shrinking without left clipping");
});

test("3. ExecutionReceiptStrip supports local model label, failure/aborted status, and non-blocking bottom-left anchor", () => {
  assert.equal(receiptsCopy("zh").originLocal, "本地模型");
  assert.equal(receiptsCopy("en").originLocal, "Local model");
  assert.equal(receiptsCopy("zh").turnFailed, "执行失败");
  assert.equal(receiptsCopy("en").turnFailed, "Turn failed");
  assert.equal(receiptsCopy("zh").turnAborted, "已停止");
  assert.equal(receiptsCopy("en").turnAborted, "Turn stopped");

  const stripSrc = read("src/receipts/ExecutionReceiptStrip.tsx");
  assert.match(stripSrc, /resolveReceiptStatus/);
  assert.match(stripSrc, /isLocalOrigin/);
  assert.match(stripSrc, /rawStatus === "failed"/);
  assert.match(stripSrc, /rawStatus === "aborted"/);

  const receiptsCss = read("src/receipts/receipts.css");
  assert.match(receiptsCss, /\.wb-receipt-strip\s*\{[^}]*left:\s*16px/, "receipt strip anchored on left of chat column");
  assert.match(receiptsCss, /\.wb-receipt-strip\s*\{[^}]*right:\s*auto/, "receipt strip does not anchor on right over file editor");
});

test("4. Arena & Branch DAG mutual exclusion, <think> folding, Branch DAG footer wrap & focus-visible rings", () => {
  // Think block parser folds complete, multiple, and streaming unclosed <think> tags cleanly.
  const complete = parseArenaThinkBlocks("<think>step 1\nstep 2</think>\n\nFinal answer.");
  assert.deepEqual(complete.thoughts, ["step 1\nstep 2"]);
  assert.equal(complete.answer, "Final answer.");
  assert.equal(complete.thinkingInProgress, false);

  const streaming = parseArenaThinkBlocks("<think>still reasoning...");
  assert.deepEqual(streaming.thoughts, ["still reasoning..."]);
  assert.equal(streaming.answer, "");
  assert.equal(streaming.thinkingInProgress, true);

  const plain = parseArenaThinkBlocks("Plain reply with no tags.");
  assert.deepEqual(plain.thoughts, []);
  assert.equal(plain.answer, "Plain reply with no tags.");

  // Mutual exclusion + winner auto-close in source.
  const arenaSrc = read("src/arena/ArenaTurnView.tsx");
  assert.match(arenaSrc, /action:\s*"branch-dag",\s*open:\s*false/, "Arena closes Branch DAG on open");
  assert.match(arenaSrc, /parseArenaThinkBlocks/, "Arena folds <think> blocks");
  assert.match(arenaSrc, /winnerCloseTimerRef/, "Arena auto-closes cleanly after winner promotion");

  const dagSrc = read("src/branchDag/BranchDagScrubber.tsx");
  assert.match(dagSrc, /action:\s*"arena",\s*open:\s*false/, "Branch DAG closes Arena on open");

  // Branch DAG footer prevents orphan Esc wrap; modal shells suppress aggressive :focus outline.
  const dagCss = read("src/branchDag/branchDag.css");
  assert.match(dagCss, /\.wb-dag-footer \.wb-key-hints\s*\{[^}]*flex-wrap:\s*nowrap/);

  const xrayCss = read("src/contextXray/contextXray.css");
  assert.match(xrayCss, /\.wb-xray-popover\[tabindex="-1"\]:focus/);
  assert.match(xrayCss, /\.wb-xray-seg:focus-visible/);

  const arenaCss = read("src/arena/arena.css");
  assert.match(arenaCss, /\.wb-arena-stage\[tabindex="-1"\]:focus/);
  assert.match(arenaCss, /\.wb-arena-prompt-input:focus-visible/);
});

test("5. Wave 2-4 settings are registered in SETTINGS_CATALOG and discoverable in zh and en", () => {
  for (const [query, expectedId] of [
    ["雷达", "models.localRadar"],
    ["Ollama", "models.localRadar"],
    ["LM Studio", "models.localRadar"],
    ["离线", "models.privacyMode"],
    ["纯本地", "models.privacyMode"],
    ["Air-Gap", "models.privacyMode"],
    ["路由", "models.router"],
    ["Router", "models.router"],
    ["快捷对话", "general.quickChat"],
    ["Quick Chat", "general.quickChat"],
  ]) {
    const hits = searchSettings(query);
    assert.ok(
      hits.some((entry) => entry.id === expectedId),
      `searchSettings("${query}") should include ${expectedId}, got [${hits.map((h) => h.id).join(", ")}]`,
    );
  }
  // Owner guardrail: about.author stays intact.
  assert.ok(SETTINGS_CATALOG.some((entry) => entry.id === "about.author"));
});

test("6. FirstRun Step 2 offers Local Engine card jumping to Local Radar / Settings › Models", () => {
  const firstRun = read("src/settings/FirstRun.tsx");
  assert.match(firstRun, /连接本机引擎/);
  assert.match(firstRun, /Local engine/);
  assert.match(firstRun, /data-choice="local-engine"/);
  assert.match(firstRun, /action:\s*"local-radar"/);
});

test("7. Compute HUD removes forbidden jargon, updates shortcut to Ctrl+Alt+G, and pauses VRAM display in Cloud mode", () => {
  const zh = computeHudCopy("zh");
  const en = computeHudCopy("en");
  assert.equal(zh.modes["air-gapped"], "纯本地离线");
  assert.ok(zh.airgapLocks.includes("锁定沙箱禁止联网"));
  assert.ok(!zh.airgapLocks.some((line) => line.includes("应用容器")));
  assert.ok(en.airgapLocks.includes("Sandbox network locked to blocked"));
  assert.ok(!en.airgapLocks.some((line) => line.includes("AppContainer")));
  assert.match(zh.escalationSummary(1200, "0.0100"), /Token/);
  assert.doesNotMatch(zh.escalationSummary(1200, "0.0100"), /令牌/);
  assert.match(zh.shortcutHint, /Ctrl\+Alt\+G/);
  assert.match(en.shortcutHint, /Ctrl\+Alt\+G/);

  const popover = read("src/computeHud/ComputeHudPopover.tsx");
  assert.match(popover, /data-vram-paused="cloud"/);
  assert.match(popover, /copy\.vramPausedCloud/);
  assert.match(popover, /mode !== "cloud" && primaryGpu/);
});

test("8. Polaris copy consistency, owner guardrail preservation, and zero Chinese punctuation violations in owned dirs", () => {
  // ModelRouterSection: no inline styles, 侧边问答 glossary.
  const router = read("src/settings/ModelRouterSection.tsx");
  assert.doesNotMatch(router, /style=\{\{/);
  assert.doesNotMatch(router, /边聊快问/);
  assert.match(router, /侧边问答/);

  // CustomApiManager: kit icon buttons and 14px scale.
  const customApi = read("src/settings/pages/CustomApiManager.tsx");
  assert.match(customApi, /className="wb-icon-btn"[^>]*onClick=\{\(\) => beginEdit\(entry\)\}/);
  assert.doesNotMatch(customApi, /<Pencil size=\{13\}/);
  assert.doesNotMatch(customApi, /<KeyRound size=\{11\}/);

  // AboutPage: chatTitle aligned to 对话 while preserving Author: 北辰 guardrail.
  const about = read("src/settings/pages/AboutPage.tsx");
  assert.match(about, /chatTitle: "对话"/);
  assert.match(about, /关注 B 站的北辰捡垃圾。/);
  assert.match(about, /Follow 北辰捡垃圾 on Bilibili\./);

  // AgentStudioCopy: no raw tool IDs in primary labels, clean ZH permissions/thinking/chat glossary.
  const agZh = agentStudioCopyOf("zh");
  const agEn = agentStudioCopyOf("en");
  for (const label of [...Object.values(agZh.toolLabels), ...Object.values(agEn.toolLabels)]) {
    assert.doesNotMatch(label, /\([a-z_]+\)/, `raw tool ID leaked into primary label: ${label}`);
  }
  assert.equal(agZh.permissions.plan, "只读规划");
  assert.equal(agZh.permissions.manual, "手动审批");
  assert.equal(agZh.permissions["accept-edits"], "自动接受编辑");
  assert.equal(agZh.thinkingLevels.minimal, "极简");
  assert.equal(agZh.thinkingLevels.xhigh, "极高");
  assert.match(agZh.mentionUsageHint, /在对话输入框中/);

  // Skill distill, Memory, Ambient copy refinements.
  assert.match(getSkillDistillCopy("zh").savedBanner("demo", true), /自定义 › 技能/);
  assert.doesNotMatch(getSkillDistillCopy("zh").savedBanner("demo", true), /Customize › Skills/);

  const memZh = memoryCopyOf("zh");
  assert.doesNotMatch(memZh.previewDescription, /令牌/);
  assert.doesNotMatch(memZh.previewBudgetLabel, /令牌/);
  assert.doesNotMatch(memZh.previewTokensSummary(100, 900, 2), /令牌/);
  assert.doesNotMatch(memZh.previewItemTokens(50), /令牌/);
  assert.doesNotMatch(memZh.fieldPinnedHelp, /令牌/);
  assert.match(memZh.previewBudgetLabel, /Token/);

  assert.equal(ambientCopy("en").quickChat.promote, "Open in main window");

  // Chinese punctuation spacing check across all owned files.
  const ownedFiles = [
    "src/agents/agentStudioCopy.ts",
    "src/computeHud/computeHudCopy.ts",
    "src/contextXray/contextXrayCopy.ts",
    "src/settings/LocalRadarSection.tsx",
    "src/settings/ModelRouterSection.tsx",
    "src/settings/pages/CustomApiManager.tsx",
  ];
  for (const rel of ownedFiles) {
    assert.doesNotMatch(read(rel), /[）】》」][，。；：、！？]/, `${rel} must have no Chinese punctuation spacing violation`);
  }
});
