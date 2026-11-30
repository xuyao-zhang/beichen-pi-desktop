import assert from "node:assert/strict";
import test from "node:test";
import { DiffSyntax, diffLanguage, tokenizeLine } from "../src/diffSyntax.ts";

const kinds = (tokens) => tokens.filter((token) => token.kind).map((token) => [token.kind, token.text]);
const joined = (tokens) => tokens.map((token) => token.text).join("");

test("languages follow the reviewed file name", () => {
  assert.equal(diffLanguage("src/App.tsx"), "js");
  assert.equal(diffLanguage("electron\\main.cjs"), "js");
  assert.equal(diffLanguage("package.json"), "json");
  assert.equal(diffLanguage("styles/review.css"), "css");
  assert.equal(diffLanguage("index.html"), "markup");
  assert.equal(diffLanguage("tools/build.ps1"), "powershell");
  assert.equal(diffLanguage("Dockerfile"), "shell");
  assert.equal(diffLanguage(".env.local"), "config");
  assert.equal(diffLanguage("README.md"), "markdown");
  assert.equal(diffLanguage("LICENSE"), undefined);
  assert.equal(diffLanguage("archive.bin"), undefined);
});

test("tokens always concatenate to the exact source line", () => {
  const samples = {
    js: ["const total = items.reduce((sum, item) => sum + item.price * 1.5e3, 0); // note", "export async function load(path: string): Promise<Map<string, number>> {",
      "const text = `value ${count} \\` tick`;", "if (a !== b && c?.d) return \"quoted \\\" mark\";", "  /* inline */ let x = 0x1f;", "", "\t\tconst 中文 = '雪';"],
    json: ["{ \"name\": \"beichen\", \"count\": -12.5e3, \"ok\": true, \"none\": null }", "  \"nested\": [1, 2, \"three\"],"],
    css: [".wb-diff-row[data-kind=\"add\"] { color: #a7b38c; margin: 0 4px 1.5em; }", "@media (max-width: 600px) {", "  /* comment */ background: var(--wb-canvas);"],
    markup: ["<button type=\"button\" aria-label='Close' disabled>Close</button>", "<!-- start comment", "<svg viewBox=\"0 0 10 10\"/>"],
    python: ["def load(path: str) -> dict:  # read", "    return {\"a\": 1, 'b': 2.5}", "    text = \"\"\"inline triple\"\"\""],
    rust: ["pub fn add(a: i32, b: i32) -> i32 { a + b } // sum", "let value: Option<String> = None;"],
    go: ["func main() { fmt.Println(\"hi\", 42) }", "var raw = `multi"],
    clike: ["public static int Count(String[] items) { return items.length; }", "#include <stdio.h>"],
    shell: ["export PATH=\"$HOME/bin:$PATH\" # prepend", "echo ${#items[@]} done", "if [ -f a ]; then echo ok; fi"],
    powershell: ["$items = Get-ChildItem -Path $env:TEMP # temp", "<# block #> Write-Output 'done'"],
    config: ["name: beichen # project", "  - item: 3", "[section]", "enabled = true", "; ini comment"],
    markdown: ["# Heading", "- list item with `code` and **bold** [link](https://example.invalid)", "> quote", "```ts"],
    sql: ["SELECT id, name FROM users WHERE id = 3 -- note", "insert into t values ('x', 2);"],
    ruby: ["def greet(name) = puts \"Hi #{name}\" # comment", "@count += 1"],
  };
  for (const [language, lines] of Object.entries(samples)) {
    let state = 0;
    for (const line of lines) {
      const result = tokenizeLine(line, language, state);
      assert.equal(joined(result.tokens), line, `${language}: ${line}`);
      state = result.state;
    }
  }
});

test("code, data and markup tokens carry the expected kinds", () => {
  const js = kinds(tokenizeLine("export const limit = 42; // cap", "js").tokens);
  assert.deepEqual(js.slice(0, 2), [["keyword", "export"], ["keyword", "const"]]);
  assert(js.some(([kind, text]) => kind === "number" && text === "42"));
  assert.deepEqual(js.at(-1), ["comment", "// cap"]);
  assert(kinds(tokenizeLine("const name = render(\"x\");", "js").tokens).some(([kind, text]) => kind === "function" && text === "render"));
  assert(kinds(tokenizeLine("let value: Map<string, number>;", "js").tokens).some(([kind, text]) => kind === "type" && text === "Map"));
  const json = kinds(tokenizeLine("\"name\": \"beichen\", \"ok\": false", "json").tokens);
  assert.deepEqual(json, [["property", "\"name\""], ["string", "\"beichen\""], ["property", "\"ok\""], ["keyword", "false"]]);
  const style = kinds(tokenizeLine("  color: #d89478;", "css").tokens);
  assert.deepEqual(style.slice(0, 2), [["property", "color"], ["operator", ":"]]);
  assert(style.some(([kind, text]) => kind === "number" && text === "#d89478"));
  const html = kinds(tokenizeLine("<a href=\"/x\">link</a>", "markup").tokens);
  assert.deepEqual(html, [["tag", "<a"], ["attribute", "href"], ["operator", "="], ["string", "\"/x\""], ["tag", ">"], ["tag", "</a>"]]);
  assert.deepEqual(kinds(tokenizeLine("echo $HOME # note", "shell").tokens), [["property", "$HOME"], ["comment", "# note"]]);
  assert.deepEqual(kinds(tokenizeLine("SELECT 1 FROM t", "sql").tokens).map(([kind]) => kind), ["keyword", "number", "keyword"]);
});

test("multi-line comments, template literals and triple strings carry their state", () => {
  const first = tokenizeLine("const a = 1; /* starts", "js");
  assert.equal(first.state, 1);
  const middle = tokenizeLine("still inside", "js", first.state);
  assert.deepEqual(middle.tokens, [{ text: "still inside", kind: "comment" }]);
  const last = tokenizeLine("ends */ const b = 2;", "js", middle.state);
  assert.equal(last.state, 0);
  assert.deepEqual(last.tokens[0], { text: "ends */", kind: "comment" });
  assert(last.tokens.some((token) => token.kind === "keyword" && token.text === "const"));
  const template = tokenizeLine("const html = `<div>", "js");
  assert.equal(template.state, 2);
  assert.equal(tokenizeLine("</div>`;", "js", 2).state, 0);
  const python = tokenizeLine("doc = \"\"\"Opening", "python");
  assert.equal(python.state, 3);
  assert.deepEqual(tokenizeLine("closing\"\"\" + x", "python", 3).tokens[0], { text: "closing\"\"\"", kind: "string" });
  assert.equal(tokenizeLine("<!-- open", "markup").state, 5);
  assert.deepEqual(tokenizeLine("--> <b>", "markup", 5).tokens.slice(0, 1), [{ text: "-->", kind: "comment" }]);
});

test("a comment opened on the removed side does not color the added side", () => {
  const lines = [
    { kind: "context", text: "function keep() {" },
    { kind: "remove", text: "  /* removed comment opens" },
    { kind: "remove", text: "  still removed comment */" },
    { kind: "add", text: "  return 1;" },
    { kind: "context", text: "}" },
  ];
  const syntax = new DiffSyntax("src/sample.ts");
  assert.deepEqual(syntax.tokens(lines, lines[2]), [{ text: "  still removed comment */", kind: "comment" }]);
  assert(syntax.tokens(lines, lines[3]).some((token) => token.kind === "keyword" && token.text === "return"));
  assert.equal(syntax.tokens(lines, lines[1]).at(-1).kind, "comment");
  assert.equal(new DiffSyntax("notes.unknown").tokens(lines, lines[0]), undefined);
});

test("tokenizing 10,000 changed lines stays far below one frame budget per mounted window", () => {
  const lines = Array.from({ length: 10_000 }, (_, index) => ({ kind: index % 2 ? "add" : "remove",
    text: `export const after${index} = "after number ${index}"; // ${index}` }));
  // The cost of the code, not of a busy machine: the best of several fresh runs (a descheduled run only ever adds time).
  const best = (runs, work) => {
    let least = Infinity;
    for (let run = 0; run < runs; run += 1) { const start = performance.now(); work(); least = Math.min(least, performance.now() - start); }
    return least;
  };
  const windowMs = best(9, () => {
    const syntax = new DiffSyntax("src/large-review.ts");
    for (let index = 0; index < 60; index += 1) syntax.tokens(lines, lines[index]);
  });
  const fullMs = best(3, () => new DiffSyntax("src/large-review.ts").tokens(lines, lines.at(-1)));
  assert(windowMs < 16, `mounted window ${windowMs}ms`);
  assert(fullMs < 600, `full scan ${fullMs}ms`);
});
