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
];
const PROPER = new Set(["Pi Desktop", "Windows Terminal"]);
const TITLE_CASE = /^[A-Z][a-z]+(?: [A-Z][a-z]+)+$/;

test("English copy in the shell, panes and plugin files is sentence case", () => {
  const offenders = [];
  for (const file of FILES) {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    for (const match of source.matchAll(/"([^"\n]{3,60})"/g)) {
      if (TITLE_CASE.test(match[1]) && !PROPER.has(match[1])) offenders.push(`${file}: ${match[1]}`);
    }
  }
  assert.deepEqual(offenders, []);
});
