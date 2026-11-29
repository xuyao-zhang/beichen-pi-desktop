import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

// Decision 2: user-facing English is US English. Scans the string literals of every source file; identifiers and state
// names such as "cancelled" (no space, lower case) are data, not copy, and search keyword lists keep both spellings.
const BRITISH = /\b(cancell(ed|ing)|colour\w*|behaviour\w*|summaris\w*|licence\w*|customis\w*|analys(e|es|ed|ing))\b/i;

function files(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

test("English copy uses US spelling", () => {
  const found = [];
  for (const file of files("src")) {
    readFileSync(file, "utf8").split(/\r?\n/).forEach((line, index) => {
      if (/keywords/.test(line) || /^\s*\/\//.test(line)) return;
      for (const literal of line.match(/"[^"\n]*"|`[^`\n]*`/g) ?? []) {
        if (/[一-鿿]/.test(literal)) continue;
        if (!/\s/.test(literal) && literal === literal.toLowerCase()) continue;
        if (BRITISH.test(literal)) found.push(`${file}:${index + 1} ${literal}`);
      }
    });
  }
  assert.deepEqual(found, []);
});
