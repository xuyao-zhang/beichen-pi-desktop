import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { builtinSlashCommands, flattenSlashSections, piSlashCommands, slashSections } from "../src/slashCommands.ts";
import { sessionControlsCopy } from "../src/sessionControlsCopy.ts";
import { getWelcomeStudioCopy } from "../src/welcome/welcomeStudioCopy.ts";
import { WORKBENCH_SHORTCUTS } from "../src/keyboard/keymapTable.ts";
import { allowedPluginChord, findShortcutConflicts, SHORTCUT_COPY } from "../src/keyboard/keymapTools.ts";
import { syncDocumentTheme } from "../src/themeSwitch.ts";
import { collapsePlanPromptForDisplay } from "../src/composerAssistProjection.ts";
import { buildPlanPrompt } from "../src/workbench/planCommand.ts";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), "utf8");

test("bundle headroom: dynamic copy imports, lazy turnTelemetryStore, no dead ArenaComposerBar mount", () => {
  const app = read("src", "App.tsx");
  assert.doesNotMatch(app, /^import \{[^}]*workbenchText[^}]*\} from "\.\/workbenchCopy"/m);
  assert.doesNotMatch(app, /^import \{[^}]*shellCopy[^}]*\} from "\.\/shell\/shellCopy"/m);
  assert.match(app, /import\("\.\/workbenchCopy"\)/);
  assert.match(app, /import\("\.\/shell\/shellCopy"\)/);

  const overlays = read("src", "app", "hooks", "DeferredWave4Overlays.tsx");
  assert.doesNotMatch(overlays, /DeferredArenaComposerBar/);
  assert.match(overlays, /onPromptRef/);
  assert.match(overlays, /onOpenSettingsRef/);
  assert.match(overlays, /\}, \[\]\);/);

  const stream = read("src", "app", "hooks", "usePiEventStream.ts");
  assert.doesNotMatch(stream, /^import \{[^}]*recordTurnStart[^}]*\} from "\.\.\/\.\.\/sessionDetails\/turnTelemetryStore"/m);
  assert.match(stream, /import\("\.\.\/\.\.\/sessionDetails\/turnTelemetryStore"\)/);
});

test("session switch race guard and IPC listener stability", () => {
  const app = read("src", "App.tsx");
  assert.match(app, /sessionLoadSeqRef/);
  assert.match(app, /if \(seq !== sessionLoadSeqRef\.current\) return;/);
  assert.match(app, /handleWave4Prompt = useCallback/);

  const lifecycle = read("src", "app", "hooks", "sessionLifecycleActions.ts");
  const selectFn = lifecycle.slice(lifecycle.indexOf("export async function selectSessionAction"));
  assert.match(selectFn.slice(0, 200), /if \(ctx\.switching\) return;/);
});

test("streaming CLS=0: fixed live reasoning viewport height in surfaceCraft.css", () => {
  const craft = read("src", "welcome", "surfaceCraft.css");
  assert.match(craft, /\.wb-reasoning-ticker-wrap > \.wb-live-reasoning-scroll\s*\{[^}]*block-size:\s*clamp\(4\.5rem,\s*18vh,\s*10rem\)/);
});

test("@ mentions CSS is imported and hover dangling comma bugs are fixed", () => {
  const mentionsView = read("src", "WorkbenchMentionViews.tsx");
  assert.match(mentionsView, /import "\.\/workbenchMentions\.css";/);

  const mentionsCss = read("src", "workbenchMentions.css");
  assert.doesNotMatch(mentionsCss, /:hover,\s*\n\s*\.wb-mention-options > \[role="option"\] > svg/);
  assert.match(mentionsCss, /\.wb-mention-options > \[role="option"\]:hover\s*\{\s*background:\s*var\(--wb-hover\);/);

  const slashCss = read("src", "workbenchSlash.css");
  assert.doesNotMatch(slashCss, /\.wb-slash-option:hover,\s*\n\s*\.wb-slash-option code/);
  assert.match(slashCss, /\.wb-slash-option:hover\s*\{\s*background:\s*var\(--wb-hover\);/);
  assert.match(slashCss, /isolation:\s*isolate;/);
});

test("slash commands include /arena and hide internal beichen-* diagnostics on empty query", () => {
  const noop = () => {};
  const zhBuiltins = builtinSlashCommands("zh", { arena: noop });
  const enBuiltins = builtinSlashCommands("en", { arena: noop });
  assert.equal(zhBuiltins.length, 1);
  assert.equal(zhBuiltins[0].name, "arena");
  assert.equal(enBuiltins[0].name, "arena");

  const combined = [
    ...zhBuiltins,
    ...piSlashCommands([
      { name: "beichen-mcp-status", description: "Inspect MCP broker", source: "extension" },
      { name: "review-pr", description: "Review PR", source: "prompt" },
    ]),
  ];
  const defaultList = flattenSlashSections(slashSections(combined, "")).map((c) => c.name);
  assert.ok(defaultList.includes("arena"));
  assert.ok(defaultList.includes("review-pr"));
  assert.ok(!defaultList.includes("beichen-mcp-status"), "internal diagnostics hidden on bare /");

  const explicitList = flattenSlashSections(slashSections(combined, "beichen")).map((c) => c.name);
  assert.ok(explicitList.includes("beichen-mcp-status"), "explicit /beichen query still finds diagnostic commands");
});

test("syncDocumentTheme keeps <html> and <body> synchronized between dark and Paper light themes", () => {
  const attrs = new Map();
  const makeStyle = () => {
    const props = new Map();
    return {
      colorScheme: "",
      backgroundColor: "",
      color: "",
      setProperty(k, v) { props.set(k, v); },
      getPropertyValue(k) { return props.get(k) ?? ""; },
    };
  };
  const body = { style: makeStyle() };
  const rootEl = {
    style: makeStyle(),
    ownerDocument: { body },
    setAttribute(k, v) { attrs.set(k, v); },
    getAttribute(k) { return attrs.get(k) ?? null; },
  };

  syncDocumentTheme({ "data-theme-dark": "false", style: { "--wb-canvas": "#faf9f7", "--wb-text": "#1c1c1b" } }, rootEl);
  assert.equal(rootEl.getAttribute("data-theme-dark"), "false");
  assert.equal(rootEl.style.colorScheme, "light");
  assert.equal(rootEl.style.backgroundColor, "#faf9f7");
  assert.equal(body.style.colorScheme, "light");
  assert.equal(body.style.backgroundColor, "#faf9f7");

  syncDocumentTheme({ "data-theme-dark": "true", style: { "--wb-canvas": "#1c1c1b", "--wb-text": "#ecebe7" } }, rootEl);
  assert.equal(rootEl.getAttribute("data-theme-dark"), "true");
  assert.equal(rootEl.style.colorScheme, "dark");
  assert.equal(body.style.colorScheme, "dark");
  assert.equal(body.style.backgroundColor, "#1c1c1b");
});

test("compute-hud rebound to Ctrl+Alt+G with zero collisions and Ctrl+Shift+G free for plugins", () => {
  const hud = WORKBENCH_SHORTCUTS.find((item) => item.id === "compute-hud");
  assert.ok(hud);
  assert.deepEqual(hud.chords, [{ key: "g", code: "KeyG", mod: true, alt: true }]);
  assert.deepEqual(findShortcutConflicts(WORKBENCH_SHORTCUTS), []);
  assert.equal(allowedPluginChord({ key: "g", code: "KeyG", mod: true, shift: true }, WORKBENCH_SHORTCUTS), true);
  assert.equal(SHORTCUT_COPY["side-chat"].label.zh, "打开侧边问答");
  assert.equal(SHORTCUT_COPY["toggle-inspector"].label.zh, "显示或隐藏检视器");
  assert.match(SHORTCUT_COPY["close-pane"].label.zh, /检视器/);
});

test("stop copy has no duplicate prefix and /plan collapses cleanly", () => {
  assert.ok(!sessionControlsCopy("zh").stopped.startsWith("已停止"));
  assert.ok(!sessionControlsCopy("en").stopped.startsWith("Stopped"));
  const prompt = buildPlanPrompt("Inspect scope", "zh");
  assert.equal(collapsePlanPromptForDisplay(prompt, "zh"), "计划：Inspect scope");
});

test("welcome studio copy, Polaris styles, skills distill entry, tooltips, dock undo, and owner easter egg", () => {
  const en = getWelcomeStudioCopy("en");
  const zh = getWelcomeStudioCopy("zh");
  assert.equal(en.dirtyChanges(1), "1 uncommitted change");
  assert.equal(en.dirtyChanges(3), "3 uncommitted changes");
  assert.equal(en.cardReviewDirtyTitle(1), "Review 1 uncommitted change");
  assert.equal(en.memoryCount(1), "1 project memory");
  assert.equal(zh.cardArenaTitle, "双模型同屏对比");

  const styles = read("src", "styles.css");
  assert.doesNotMatch(styles, /Bahnschrift/);
  assert.doesNotMatch(styles, /text-transform:\s*uppercase/);

  const skillsPanel = read("src", "WorkbenchSkillLibraryPanel.tsx");
  assert.match(skillsPanel, /skill-distill-trigger/);
  assert.match(skillsPanel, /从当前会话提炼技能/);
  assert.match(skillsPanel, /Distill from session/);

  const tips = read("src", "shell", "titleTips.ts");
  assert.match(tips, /addEventListener\("resize", dismiss\)/);
  assert.match(tips, /"mousedown"/);
  assert.match(tips, /isBlockedByModal/);

  const star = read("src", "shell", "ShellStar.tsx");
  assert.match(star, /关注 B 站的北辰捡垃圾/);
  assert.match(star, /Follow 北辰捡垃圾 on Bilibili/);

  const app = read("src", "App.tsx");
  assert.match(app, /Closed “\$\{label\}”\./);
  assert.match(app, /已关闭“\$\{label\}”。/);

  const shellCss = read("src", "design", "shell.css");
  assert.match(shellCss, /\.wb-session-row\.current :is\([^)]*\.wb-session-title-text[^)]*time[^)]*\)/);
  assert.match(shellCss, /\.shell-titlebar:has\(\.meteor-promo\)/);

  const attention = read("src", "useSessionAttention.ts");
  assert.match(attention, /const activeSessionId = looking \? currentSessionId : undefined;/);
});
