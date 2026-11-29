import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

/* Decision 2: US English in every visible en string (R6 N-P2-4, A4-P2-2). Identifier names and Pi's raw
 * "cancelled" state ids are not copy, so only quoted text that reads as words is checked. */
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const walk = (dir) => fs.readdirSync(path.join(root, dir), { withFileTypes: true })
  .flatMap((entry) => entry.isDirectory() ? walk(path.join(dir, entry.name))
    : /\.(ts|tsx)$/.test(entry.name) ? [path.join(dir, entry.name)] : []);
const BRITISH = /\b(cancell(ed|ing)|colour|behaviour|summaris|analys(e|ing)\b|licence|customis|organis)/i;

test("visible en strings use US spelling", () => {
  const offenders = [];
  for (const file of walk("src")) {
    if (file.endsWith("catalog.ts")) continue; // search keywords carry both spellings on purpose
    const lines = fs.readFileSync(path.join(root, file), "utf8").split(/\r?\n/);
    lines.forEach((line, index) => {
      for (const match of line.matchAll(/"([^"]*)"/g)) {
        const value = match[1];
        if (!/[A-Za-z]+ [A-Za-z]+|^[A-Z][a-z]+$|…/.test(value) || /[a-z][A-Z]/.test(value.split(" ")[0]) && !value.includes(" ")) continue;
        if (/^[a-z_]+$/.test(value)) continue; // a state id such as "cancelled"
        if (BRITISH.test(value) && !/^(\^?\/)/.test(value)) offenders.push(`${file}:${index + 1} ${value.slice(0, 60)}`);
      }
    });
  }
  assert.deepEqual(offenders, []);
});

/* R6 N-P2-13: the Customize terms stay distinct and consistent between the tab, the chip and the detail pane. */
test("Customize terms are distinct in zh and agree between the plugin chip and detail pane", async () => {
  const page = fs.readFileSync(path.join(root, "src/customize/CustomizePage.tsx"), "utf8");
  const zhTabs = /zh: \{[\s\S]*?tabs: \{([^}]*)\}/.exec(page)?.[1] ?? "";
  const instructions = /instructions: "([^"]+)"/.exec(zhTabs)?.[1];
  const commands = /commands: "([^"]+)"/.exec(zhTabs)?.[1];
  assert(instructions && commands && instructions !== commands, "zh Instructions and Commands tabs are different words");
  assert(instructions !== "指令", "zh Instructions is not the near-synonym of 命令");
  const { pluginCopy } = await import("../src/plugins/pluginCopy.ts");
  assert.equal(pluginCopy("en").badges.keybindings, "Shortcuts");
  assert.equal(pluginCopy("zh").badges.keybindings, "快捷键");
});

/* R6 N-P2-5: a full-width bracket followed by full-width punctuation renders with a visible gap in the UI font. */
test("plugin and Customize zh copy avoids a closing bracket right before punctuation", () => {
  const offenders = [];
  for (const file of [...walk("src/plugins"), ...walk("src/customize"), "src/sideChatCopy.ts", "src/ecosystemPanelCopy.ts"]) {
    fs.readFileSync(path.join(root, file), "utf8").split(/\r?\n/).forEach((line, index) => {
      if (/[）」][，。；、]/.test(line)) offenders.push(`${file}:${index + 1}`);
    });
  }
  assert.deepEqual(offenders, []);
});

// Decision 2: user-facing English is US English. Scans the string literals of every source file; identifiers and state
// names such as "cancelled" (no space, lower case) are data, not copy, and search keyword lists keep both spellings.
const BRITISH_LITERAL = /\b(cancell(ed|ing)|colour\w*|behaviour\w*|summaris\w*|licence\w*|customis\w*|analys(e|es|ed|ing))\b/i;

function sourceFiles(dir) {
  return fs.readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return fs.statSync(full).isDirectory() ? sourceFiles(full) : /\.(ts|tsx)$/.test(name) ? [full] : [];
  });
}

test("English copy uses US spelling in string and template literals", () => {
  const found = [];
  for (const file of sourceFiles("src")) {
    fs.readFileSync(file, "utf8").split(/\r?\n/).forEach((line, index) => {
      if (/keywords/.test(line) || /^\s*\/\//.test(line)) return;
      for (const literal of line.match(/"[^"\n]*"|`[^`\n]*`/g) ?? []) {
        if (/[一-鿿]/.test(literal)) continue;
        if (!/\s/.test(literal) && literal === literal.toLowerCase()) continue;
        if (BRITISH_LITERAL.test(literal)) found.push(`${file}:${index + 1} ${literal}`);
      }
    });
  }
  assert.deepEqual(found, []);
});
