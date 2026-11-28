import assert from "node:assert/strict";
import test from "node:test";
import { syntaxLanguage, tokenizeLine } from "../src/syntaxHighlight.ts";

const typed = (line, language) => tokenizeLine(line, language).filter((token) => token.type).map((token) => `${token.type}:${token.text}`);

test("languages resolve from paths and fenced info strings", () => {
  assert.equal(syntaxLanguage("src/App.tsx"), "js");
  assert.equal(syntaxLanguage("C:\\repo\\tools\\build.PS1"), "ps1");
  assert.equal(syntaxLanguage("language-python"), "py");
  assert.equal(syntaxLanguage("language-ts"), "js");
  assert.equal(syntaxLanguage("Cargo.toml"), "yaml");
  assert.equal(syntaxLanguage("README.md"), undefined);
  assert.equal(syntaxLanguage(undefined), undefined);
});

test("TypeScript lines produce keyword, function, string, number, type and comment tokens", () => {
  assert.deepEqual(typed(`export const total = sum(values, 0x1F) + 2.5e3; // pure`, "js"),
    ["keyword:export", "keyword:const", "function:sum", "number:0x1F", "number:2.5e3", "comment:// pure"]);
  assert.deepEqual(typed(`const label: Label = \`id \${1}\` + 'a\\'b' ?? null;`, "js"),
    ["keyword:const", "type:Label", "string:`id ${1}`", "string:'a\\'b'", "constant:null"]);
  assert.deepEqual(typed("a /* x */ b x-1", "js"), ["comment:/* x */", "number:1"]);
});

test("other grammars keep their own comment and keyword rules", () => {
  assert.deepEqual(typed("def run(self): return None  # done", "py"), ["keyword:def", "function:run", "constant:self", "keyword:return", "constant:None", "comment:# done"]);
  assert.deepEqual(typed(".card { margin-top: 12px; color: inherit } @media print {}", "css"), ["number:12", "constant:inherit", "keyword:@media"]);
  assert.deepEqual(typed("SELECT id FROM users -- all", "sql"), ["keyword:SELECT", "keyword:FROM", "comment:-- all"]);
  assert.deepEqual(typed("if ($true) { Write-Host 'ok' } <# note #>", "ps1"), ["keyword:if", "constant:$true", "string:'ok'", "comment:<# note #>"]);
});

test("tokenizing never changes the text, even for unterminated or unusual input", () => {
  const samples = ["", " ", "'unterminated", "/* open", "a\\", "π = 3.14 // 圆周率", "\t\tfoo(bar)\r", "@decorator class A {}", "0.5.6", "x".repeat(2000)];
  for (const language of [undefined, "js", "py", "css", "sh", "ps1", "rust", "go", "c", "json", "yaml", "sql"]) {
    for (const line of samples) {
      assert.equal(tokenizeLine(line, language).map((token) => token.text).join(""), line, `${language}: ${JSON.stringify(line.slice(0, 20))}`);
    }
  }
});

test("a 10,000-line diff worth of lines tokenizes quickly", () => {
  const line = `export const after${"1234"} = "after number 1234"; // comment`;
  const started = performance.now();
  for (let index = 0; index < 10_000; index++) tokenizeLine(line, "js");
  assert(performance.now() - started < 1500, "line tokenizer stays fast enough for virtualized rows");
});
