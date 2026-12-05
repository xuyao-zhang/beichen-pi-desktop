import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

/*
 * A-P2-6: English interface copy is sentence case ("Code review", not "Code Review"). A string made only of two or more
 * capitalized words is Title Case; proper names are the short allow-list below.
 */
const FILES = [
  "src/reviewCopy.ts", "src/reviewLabels.ts", "src/workbenchCodeReviewCopy.ts", "src/shell/shellCopy.ts", "src/sessionDetails/sessionDetailsCopy.ts",
  "src/plugins/pluginCopy.ts", "src/sessionAttentionCopy.ts", "src/keyboard/keymapTools.ts", "src/WorkbenchEnvironmentPanel.tsx",
  "src/WorkspaceLifecyclePanel.tsx", "src/toolActivityWords.ts",
  "src/agents/agentStudioCopy.ts", "src/memory/memoryCopy.ts", "src/ambient/ambientCopy.ts", "src/computeHud/computeHudCopy.ts",
  "src/contextXray/contextXrayCopy.ts", "src/arena/arenaCopy.ts", "src/branchDag/branchDagCopy.ts", "src/skills/skillDistillCopy.ts",
  "src/welcome/welcomeStudioCopy.ts",
];
const PROPER = new Set([
  "Pi Desktop", "Windows Terminal",
  "Agent Studio", "Quick Chat", "Memory Graph", "Context X-Ray", "Windows Explorer", "Local Radar", "Air-Gapped",
  "Arena", "MCP", "Git", "Pi", "GPU", "VRAM", "KV-Cache", "DAG", "API", "URL", "CLI", "IDE", "JSON", "CSV", "PDF",
  "SVG", "HTML", "PowerShell", "Ollama", "LM Studio", "vLLM", "SGLang", "Bilibili",
]);
const PROPER_PATTERN = new RegExp(
  `\\b(?:${[...PROPER].sort((a, b) => b.length - a.length).map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\\b`,
  "g",
);
const TITLE_CASE = /^[A-Z][a-z]+(?: [A-Z][a-z]+)+$/;

function isSentenceCaseViolation(text) {
  if (!TITLE_CASE.test(text) || PROPER.has(text)) return false;
  const normalized = text.replace(PROPER_PATTERN, (term) => term.toLowerCase());
  return TITLE_CASE.test(normalized);
}

test("English copy in the shell, panes and plugin files is sentence case", () => {
  const offenders = [];
  for (const file of FILES) {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    for (const match of source.matchAll(/"([^"\n]{3,60})"/g)) {
      if (isSentenceCaseViolation(match[1])) offenders.push(`${file}: ${match[1]}`);
    }
  }
  assert.deepEqual(offenders, []);
});
