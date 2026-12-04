import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { extractPolyglotSymbols, polyglotLanguageFor } from "../electron/indexing/polyglot.cjs";
import { WorkspaceIndex } from "../electron/indexing/workspace-index.cjs";

async function write(root, rel, content) {
  const full = path.join(root, rel);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, content, "utf8");
}

async function createWorkspaceFixture(t) {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "beichen-polyglot-index-"));
  const project = path.join(root, "project");
  const dbPath = path.join(root, "app", "index.sqlite");
  await fs.mkdir(project, { recursive: true });
  const instances = [];
  t.after(async () => {
    for (const inst of instances.reverse()) await inst.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  return {
    root,
    project,
    dbPath,
    openIndex() {
      const inst = new WorkspaceIndex({ databasePath: dbPath });
      instances.push(inst);
      return inst;
    },
  };
}

test("polyglotLanguageFor maps all required extensions accurately", () => {
  assert.equal(polyglotLanguageFor("utils.py"), "python");
  assert.equal(polyglotLanguageFor("stubs.pyi"), "python");
  assert.equal(polyglotLanguageFor("src/lib.rs"), "rust");
  assert.equal(polyglotLanguageFor("cmd/main.go"), "go");
  assert.equal(polyglotLanguageFor("src/core.c"), "c");
  assert.equal(polyglotLanguageFor("include/core.h"), "c");
  assert.equal(polyglotLanguageFor("src/engine.cpp"), "cpp");
  assert.equal(polyglotLanguageFor("src/engine.hpp"), "cpp");
  assert.equal(polyglotLanguageFor("Services/Order.cs"), "csharp");
  assert.equal(polyglotLanguageFor("App.java"), "java");
  assert.equal(polyglotLanguageFor("theme.css"), "css");
  assert.equal(polyglotLanguageFor("tokens.scss"), "scss");
  assert.equal(polyglotLanguageFor("README.md"), "markdown");
  assert.equal(polyglotLanguageFor("docs/guide.mdx"), "markdown");
  assert.equal(polyglotLanguageFor("src/app.ts"), undefined);
  assert.equal(polyglotLanguageFor("data.bin"), undefined);
});

test("Python extractor handles def, async def, class, methods, constants, and ignores comments/docstrings", () => {
  const source = [
    "# def commented_out(): pass",
    'MAX_RETRIES = 5',
    'DEFAULT_TIMEOUT: float = 30.0',
    '"""',
    'class GhostClass:',
    '    def ghost_method(self):',
    '        pass',
    '"""',
    "",
    "def compute_score(items):",
    '    text = "def inside_string(): pass"',
    "    return len(items)",
    "",
    "async def fetch_remote(url: str):",
    "    return url",
    "",
    "class DataPipeline:",
    "    def run_step(self, value):",
    "        return value",
    "    async def flush(self):",
    "        return None",
  ].join("\n");

  const symbols = extractPolyglotSymbols("utils.py", source);
  const byName = new Map(symbols.map((s) => [s.name, s]));
  assert.deepEqual(byName.get("MAX_RETRIES"), { name: "MAX_RETRIES", kind: "constant", line: 2, column: 1 });
  assert.deepEqual(byName.get("DEFAULT_TIMEOUT"), { name: "DEFAULT_TIMEOUT", kind: "constant", line: 3, column: 1 });
  assert.deepEqual(byName.get("compute_score"), { name: "compute_score", kind: "function", line: 10, column: 5 });
  assert.deepEqual(byName.get("fetch_remote"), { name: "fetch_remote", kind: "function", line: 14, column: 11 });
  assert.deepEqual(byName.get("DataPipeline"), { name: "DataPipeline", kind: "class", line: 17, column: 7 });
  assert.deepEqual(byName.get("run_step"), { name: "run_step", kind: "method", line: 18, column: 9 });
  assert.deepEqual(byName.get("flush"), { name: "flush", kind: "method", line: 20, column: 15 });
  assert.equal(byName.has("commented_out"), false);
  assert.equal(byName.has("GhostClass"), false);
  assert.equal(byName.has("inside_string"), false);
});

test("Rust extractor handles fn, pub/async fn, struct, enum, trait, impl, mod, type, const and nested comments", () => {
  const source = [
    "/* outer /* fn nested_comment_fn() {} */ still comment */",
    "pub mod storage;",
    "pub const MAX_POOL_SIZE: usize = 16;",
    "pub type NodeId = u64;",
    "pub struct GraphEngine {",
    "    count: usize,",
    "}",
    "pub enum QueryStatus { Ready, Busy }",
    "pub trait Indexable {",
    "    fn index_key(&self) -> NodeId;",
    "}",
    "impl GraphEngine {",
    "    pub async fn execute_query(&self) -> usize {",
    '        let fake = r#"fn inside_raw() {}"#;',
    "        self.count",
    "    }",
    "}",
    "impl Indexable for GraphEngine {",
    "    fn index_key(&self) -> NodeId { 1 }",
    "}",
    "pub(crate) fn helper_boot() {}",
  ].join("\n");

  const symbols = extractPolyglotSymbols("src/engine.rs", source);
  const summary = symbols.map((s) => `${s.kind}:${s.name}@${s.line}`);
  assert.ok(summary.includes("module:storage@2"));
  assert.ok(summary.includes("constant:MAX_POOL_SIZE@3"));
  assert.ok(summary.includes("type:NodeId@4"));
  assert.ok(summary.includes("struct:GraphEngine@5"));
  assert.ok(summary.includes("enum:QueryStatus@8"));
  assert.ok(summary.includes("trait:Indexable@9"));
  assert.ok(summary.includes("method:index_key@10"));
  assert.ok(summary.includes("impl:GraphEngine@12"));
  assert.ok(summary.includes("method:execute_query@13"));
  assert.ok(summary.includes("impl:Indexable for GraphEngine@18"));
  assert.ok(summary.includes("function:helper_boot@21"));
  assert.ok(!symbols.some((s) => s.name === "nested_comment_fn" || s.name === "inside_raw"));
});

test("Go extractor handles functions, receiver methods, structs, interfaces, and const/var blocks", () => {
  const source = [
    "package server",
    "",
    "const (",
    "    DefaultPort = 8080",
    "    MaxBodyBytes = 1024",
    ")",
    "var GlobalVersion = `func fakeInRawString() {}`",
    "type Config struct {",
    "    Port int",
    "}",
    "type Store interface {",
    "    Get(key string) string",
    "}",
    "func StartServer(cfg Config) error {",
    "    return nil",
    "}",
    "func (c *Config) Endpoint() string {",
    "    return \"localhost\"",
    "}",
  ].join("\n");

  const symbols = extractPolyglotSymbols("server.go", source);
  const summary = symbols.map((s) => `${s.kind}:${s.name}@${s.line}`);
  assert.ok(summary.includes("constant:DefaultPort@4"));
  assert.ok(summary.includes("constant:MaxBodyBytes@5"));
  assert.ok(summary.includes("variable:GlobalVersion@7"));
  assert.ok(summary.includes("struct:Config@8"));
  assert.ok(summary.includes("interface:Store@11"));
  assert.ok(summary.includes("function:StartServer@14"));
  assert.ok(summary.includes("method:Endpoint@17"));
  assert.ok(!symbols.some((s) => s.name === "fakeInRawString"));
});

test("C, C++, C#, and Java extractors resolve types, namespaces, functions, and methods without matching body calls", () => {
  const cppSource = [
    "#define ENGINE_VERSION 3",
    "namespace render {",
    "class CanvasRenderer {",
    "public:",
    "    CanvasRenderer(int w);",
    "    void drawFrame(int width, int height) {",
    "        if (width > 0) {",
    "            helper_call(width);",
    "        }",
    "    }",
    "};",
    "enum class BlendMode { Alpha, Additive };",
    "}",
    "int compute_crc(const char *data, int len) {",
    "    return len;",
    "}",
  ].join("\n");

  const cppSymbols = extractPolyglotSymbols("renderer.cpp", cppSource);
  assert.ok(cppSymbols.some((s) => s.kind === "constant" && s.name === "ENGINE_VERSION"));
  assert.ok(cppSymbols.some((s) => s.kind === "namespace" && s.name === "render"));
  assert.ok(cppSymbols.some((s) => s.kind === "class" && s.name === "CanvasRenderer"));
  assert.ok(cppSymbols.some((s) => s.kind === "method" && s.name === "CanvasRenderer"));
  assert.ok(cppSymbols.some((s) => s.kind === "method" && s.name === "drawFrame"));
  assert.ok(cppSymbols.some((s) => s.kind === "enum" && s.name === "BlendMode"));
  assert.ok(cppSymbols.some((s) => s.kind === "function" && s.name === "compute_crc"));
  assert.ok(!cppSymbols.some((s) => s.name === "helper_call" || s.name === "if"));

  const csharpSource = [
    "namespace Beichen.Orders {",
    "  public interface IOrderStore { }",
    "  public sealed class OrderService {",
    "    public async Task<string> CreateOrderAsync(int id) {",
    "      Console.WriteLine(id);",
    '      var note = @"public class FakeInVerbatim {}";',
    "      return id.ToString();",
    "    }",
    "  }",
    "}",
  ].join("\n");
  const csSymbols = extractPolyglotSymbols("OrderService.cs", csharpSource);
  assert.ok(csSymbols.some((s) => s.kind === "namespace" && s.name === "Beichen.Orders"));
  assert.ok(csSymbols.some((s) => s.kind === "interface" && s.name === "IOrderStore"));
  assert.ok(csSymbols.some((s) => s.kind === "class" && s.name === "OrderService"));
  assert.ok(csSymbols.some((s) => s.kind === "method" && s.name === "CreateOrderAsync"));
  assert.ok(!csSymbols.some((s) => s.name === "FakeInVerbatim" || s.name === "WriteLine"));

  const javaSource = [
    "public class UserRepository {",
    "  public String findById(long id) {",
    "    if (id < 0) return null;",
    "    return String.valueOf(id);",
    "  }",
    "}",
  ].join("\n");
  const javaSymbols = extractPolyglotSymbols("UserRepository.java", javaSource);
  assert.ok(javaSymbols.some((s) => s.kind === "class" && s.name === "UserRepository"));
  assert.ok(javaSymbols.some((s) => s.kind === "method" && s.name === "findById"));
});

test("CSS/SCSS and Markdown extractors handle custom properties, selectors, keyframes, and ATX headings safely", () => {
  const cssSource = [
    "/* .commented-selector {} */",
    ":root {",
    "  --wb-surface: #1e1f24;",
    "  --wb-accent: #4c8dff;",
    "}",
    "#app-shell .panel-card {",
    "  color: #ffffff;",
    "  background: #101216;",
    "}",
    "@keyframes pulseFade {",
    "  from { opacity: 0; }",
    "  to { opacity: 1; }",
    "}",
  ].join("\n");

  const cssSymbols = extractPolyglotSymbols("theme.css", cssSource);
  assert.ok(cssSymbols.some((s) => s.kind === "variable" && s.name === "--wb-surface"));
  assert.ok(cssSymbols.some((s) => s.kind === "variable" && s.name === "--wb-accent"));
  assert.ok(cssSymbols.some((s) => s.kind === "selector" && s.name === "#app-shell"));
  assert.ok(cssSymbols.some((s) => s.kind === "class" && s.name === ".panel-card"));
  assert.ok(cssSymbols.some((s) => s.kind === "keyframes" && s.name === "pulseFade"));
  assert.ok(!cssSymbols.some((s) => s.name === "#ffffff" || s.name === "#101216" || s.name === ".commented-selector"));

  const mdSource = [
    "---",
    "# frontmatter comment",
    "title: Guide",
    "---",
    "# Architecture Overview",
    "## Indexing Pipeline",
    "```python",
    "# Not a heading inside fenced code",
    "```",
    "~~~bash",
    "## Also ignored inside tilde fence",
    "~~~",
    "### Storage Schema ###",
    "#### Incremental Updates",
    "##### Level 5 omitted",
  ].join("\n");

  const mdSymbols = extractPolyglotSymbols("README.md", mdSource);
  assert.deepEqual(
    mdSymbols.map((s) => ({ name: s.name, kind: s.kind, line: s.line })),
    [
      { name: "Architecture Overview", kind: "heading", line: 5 },
      { name: "Indexing Pipeline", kind: "heading", line: 6 },
      { name: "Storage Schema", kind: "heading", line: 13 },
      { name: "Incremental Updates", kind: "heading", line: 14 },
    ],
  );
});

test("WorkspaceIndex indexes polyglot symbols incrementally in SQLite alongside TS/JS semantic lookup", { timeout: 25_000 }, async (t) => {
  const f = await createWorkspaceFixture(t);
  await Promise.all([
    write(f.project, "src/app.ts", "export function greetUser(name: string) { return name; }\nconst out = greetUser('pi');\n"),
    write(f.project, "utils.py", "API_VERSION = '2.0'\n\ndef normalize_path(raw: str) -> str:\n    return raw.strip()\n\nclass PathHelper:\n    def join_all(self, parts):\n        return '/'.join(parts)\n"),
    write(f.project, "src/lib.rs", "pub struct TokenBudget { pub limit: usize }\npub fn estimate_cost() -> usize { 42 }\n"),
    write(f.project, "cmd/main.go", "package main\ntype Worker struct{}\nfunc (w *Worker) RunJob() {}\n"),
    write(f.project, "styles/app.css", ":root { --surface-bg: #111; }\n.composer-box { color: #fff; }\n@keyframes slideUp {}\n"),
    write(f.project, "README.md", "# Beichen Pi Desktop\n## Quick Start\n"),
  ]);

  const index = f.openIndex();
  const initial = await index.status(f.project);
  assert.equal(initial.stats.parsed, 6);

  // Verify @ symbol resolution across Python (utils.py), Rust, Go, CSS, Markdown, and TS.
  const pyRes = await index.search(f.project, { query: "normalize_path", kinds: ["symbol"] });
  assert.ok(pyRes.hits.some((h) => h.path === "utils.py" && h.label === "normalize_path" && h.line === 3));

  const rsRes = await index.search(f.project, { query: "TokenBudget", kinds: ["symbol"] });
  assert.ok(rsRes.hits.some((h) => h.path === "src/lib.rs" && h.label === "TokenBudget" && h.symbolKind === "struct"));

  const goRes = await index.search(f.project, { query: "RunJob", kinds: ["symbol"] });
  assert.ok(goRes.hits.some((h) => h.path === "cmd/main.go" && h.label === "RunJob" && h.symbolKind === "method"));

  const cssRes = await index.search(f.project, { query: "--surface-bg", kinds: ["symbol"] });
  assert.ok(cssRes.hits.some((h) => h.path === "styles/app.css" && h.label === "--surface-bg"));

  const mdRes = await index.search(f.project, { query: "Quick Start", kinds: ["symbol"] });
  assert.ok(mdRes.hits.some((h) => h.path === "README.md" && h.label === "Quick Start" && h.symbolKind === "heading"));

  // TS semantic definitions still work cleanly and reject polyglot semantic queries gracefully.
  const tsDefs = await index.definitions(f.project, { path: "src/app.ts", line: 2, column: 13 });
  assert.equal(tsDefs.locations[0].path, "src/app.ts");
  assert.equal(tsDefs.locations[0].line, 1);
  await assert.rejects(index.definitions(f.project, { path: "utils.py", line: 3, column: 5 }), /index_language_unavailable/);

  await index.close();

  // Reopen SQLite index: 100% cache reuse (0 files re-parsed!).
  const reopened = f.openIndex();
  const second = await reopened.status(f.project);
  assert.equal(second.stats.parsed, 0);
  assert.ok(second.stats.reused >= 6);

  // Modify ONLY utils.py and refresh: only 1 file re-parsed incrementally!
  await write(f.project, "utils.py", "API_VERSION = '2.1'\n\ndef normalize_path(raw: str) -> str:\n    return raw.strip()\n\ndef added_python_helper():\n    return True\n");
  const updated = await reopened.refresh(f.project);
  assert.equal(updated.stats.parsed, 1);
  const addedHit = await reopened.search(f.project, { query: "added_python_helper", kinds: ["symbol"] });
  assert.ok(addedHit.hits.some((h) => h.path === "utils.py" && h.label === "added_python_helper"));
});
