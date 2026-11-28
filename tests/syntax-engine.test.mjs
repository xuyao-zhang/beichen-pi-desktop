import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { tokenizeLine as engineLine, tokenizeLines } from "../src/syntaxTokens.ts";
import { DiffSyntax, tokenizeLine as diffLine } from "../src/diffSyntax.ts";
import { syntaxLanguage, tokenizeBlock, tokenizeLine as fenceLine } from "../src/syntaxHighlight.ts";

const source = fileURLToPath(new URL("../src/", import.meta.url));
const kinds = (tokens, field) => tokens.filter((token) => token[field]).map((token) => `${token[field]}:${token.text}`);

test("the Diff and Markdown adapters are one engine: identical text and mapped kinds", () => {
  assert.equal(diffLine, engineLine, "the Diff re-exports the shared engine");
  const samples = [
    ["js", "js", "export const total = sum(values, 0x1F) + 2.5e3; // pure"],
    ["py", "python", "def run(self): return None  # done"],
    ["sql", "sql", "SELECT id FROM users -- all"],
    ["ps1", "powershell", "if ($true) { Write-Host 'ok' } <# note #>"],
    ["markup", "markup", "<a href=\"/x\">link</a>"],
  ];
  const palette = { keyword: "keyword", constant: "constant", string: "string", number: "number", comment: "comment", function: "function",
    type: "type", tag: "keyword", attribute: "type" };
  for (const [fence, engine, line] of samples) {
    const shared = engineLine(line, engine).tokens;
    const fenced = fenceLine(line, fence);
    assert.equal(fenced.map((token) => token.text).join(""), line);
    // Every coloured Markdown span is exactly a coloured engine token with the mapped type.
    const mapped = [];
    for (const token of shared) {
      const type = palette[token.kind];
      if (mapped.length && mapped.at(-1).type === type) mapped.at(-1).text += token.text;
      else mapped.push({ type, text: token.text });
    }
    assert.deepEqual(kinds(fenced, "type"), kinds(mapped, "type"), fence);
  }
});

test("literal constants get their own kind in the Diff, units stay plain and JSON keeps its keyword literals", () => {
  assert.deepEqual(kinds(engineLine("return value ?? null;", "js").tokens, "kind").filter((entry) => !entry.startsWith("operator")),
    ["keyword:return", "constant:null"]);
  assert.deepEqual(kinds(engineLine("if ($true) { $items }", "powershell").tokens, "kind").filter((entry) => !entry.startsWith("operator")),
    ["keyword:if", "constant:$true", "property:$items"]);
  assert.deepEqual(kinds(engineLine("  margin: 0 4px 1.5em; color: inherit;", "css").tokens, "kind").filter((entry) => !entry.startsWith("operator")),
    ["property:margin", "number:0", "number:4", "number:1.5", "property:color", "constant:inherit"]);
  assert.deepEqual(kinds(engineLine("\"ok\": false", "json").tokens, "kind"), ["property:\"ok\"", "keyword:false"]);
  assert.deepEqual(kinds(engineLine("enabled: yes", "config").tokens, "kind"), ["property:enabled", "operator::", "constant:yes"]);
});

test("a fenced block carries comments and strings across lines like the Diff does", () => {
  const fence = "const a = 1; /* opens\nstill a comment\nends */ let b = `x\ny`;";
  const lines = tokenizeBlock(fence, "js");
  assert.equal(lines.map((tokens) => tokens.map((token) => token.text).join("")).join("\n"), fence);
  assert.deepEqual(lines[1], [{ text: "still a comment", type: "comment" }]);
  assert.deepEqual(lines[2].slice(0, 2), [{ text: "ends */", type: "comment" }, { text: " " }]);
  assert.deepEqual(lines[3][0], { text: "y`", type: "string" });
  // The Diff walks the same states over the same lines.
  const diff = new DiffSyntax("sample.ts");
  const rows = fence.split("\n").map((text) => ({ kind: "context", text }));
  assert.deepEqual(diff.tokens(rows, rows[1]), tokenizeLines(fence.split("\n"), "js")[1]);
  // A line tokenized alone still never leaks state.
  assert.deepEqual(fenceLine("still a comment", "js"), [{ text: "still a comment" }]);
});

test("fences gain the Diff's markup and Ruby grammars without new info-string meanings", () => {
  assert.equal(syntaxLanguage("language-html"), "markup");
  assert.equal(syntaxLanguage("language-rb"), "ruby");
  assert.equal(syntaxLanguage("language-console"), "sh");
  assert.equal(syntaxLanguage("README.md"), undefined);
  assert.deepEqual(kinds(fenceLine("<b class=\"x\">hi</b>", "markup"), "type"), ["keyword:<b", "type:class", "string:\"x\"", "keyword:>", "keyword:</b>"]);
  assert.deepEqual(kinds(fenceLine("def greet = nil # done", "ruby"), "type"), ["keyword:def", "constant:nil", "comment:# done"]);
});

test("the shared tokenizer stays out of the initial bundle: only lazy chunks import it", () => {
  const seen = new Set();
  const pending = [path.join(source, "main.tsx")];
  while (pending.length) {
    const file = pending.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    const text = fs.readFileSync(file, "utf8");
    // Static imports and re-exports only; import("./x") is a lazy chunk boundary.
    for (const match of text.matchAll(/^\s*(?:import|export)\s[^;]*?from\s+["'](\.{1,2}\/[^"']+)["']/gm)) {
      if (/^\s*import\s+type\s/.test(match[0]) || /^\s*export\s+type\s/.test(match[0])) continue;
      const base = path.resolve(path.dirname(file), match[1]);
      const resolved = [base, base + ".ts", base + ".tsx"].find((candidate) => fs.existsSync(candidate) && fs.statSync(candidate).isFile());
      if (resolved && /\.(ts|tsx)$/.test(resolved)) pending.push(resolved);
    }
  }
  const names = [...seen].map((file) => path.basename(file));
  assert(names.includes("App.tsx"), "the walk reaches the app shell");
  for (const lazy of ["syntaxTokens.ts", "diffSyntax.ts", "syntaxHighlight.ts", "WorkbenchDiff.tsx", "MarkdownRenderer.tsx"]) {
    assert(!names.includes(lazy), `${lazy} is statically reachable from the entry`);
  }
});
