import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { parseRule, normalizeRules, readRules, ruleMatches, applyRules } = require("../electron/workbench/permission-rules.cjs");
const { POWERSHELL_TOOL } = require("../electron/workbench/permissions.cjs");

const cwd = process.platform === "win32" ? "C:\\work\\project" : "/work/project";

test("rules parse to a canonical text and refuse anything ambiguous", () => {
  assert.deepEqual(parseRule(" Edit(./src/**) "), { text: "Edit(src/**)", tool: "Edit", specifier: "src/**" });
  assert.deepEqual(parseRule("Read(docs\\*.md)"), { text: "Read(docs/*.md)", tool: "Read", specifier: "docs/*.md" });
  assert.equal(parseRule("WebSearch").text, "WebSearch");
  assert.equal(parseRule("PowerShell(npm test*)").specifier, "npm test*");
  assert.equal(parseRule("WebFetch(domain:*.example.com)").text, "WebFetch(domain:*.example.com)");
  assert.equal(parseRule("MCP(search_docs)").text, "MCP(search_docs)");
  for (const bad of ["", "Bash(ls)", "Edit()", "Edit(../outside)", "Edit(C:/x)", "Edit(/etc/**)", "WebSearch(x)", "PowerShell(np*m test)",
    "WebFetch(example.com)", "WebFetch(domain:exa mple.com)", "MCP(bad name)", "Edit(a\nb)", "x".repeat(500), 7]) {
    assert.throws(() => parseRule(bad), { code: "permission_rule_invalid" }, String(bad));
  }
  assert.deepEqual(normalizeRules({ allow: ["Edit(./a/**)", "Edit(a/**)"], deny: ["WebSearch"] }), { deny: ["WebSearch"], ask: [], allow: ["Edit(a/**)"] });
  assert.throws(() => normalizeRules({ allow: ["Bash(x)"] }), { code: "permission_rule_invalid" });
  assert.throws(() => normalizeRules({ always: [] }), { code: "permission_rules_invalid" });
  assert.throws(() => normalizeRules({ allow: Array.from({ length: 101 }, (_, i) => `MCP(t${i})`) }), { code: "permission_rules_invalid" });
  // Stored rules are read leniently: invalid entries are skipped.
  assert.deepEqual(readRules({ allow: ["Bash(x)", "WebSearch"], ask: "nope" }), { deny: [], ask: [], allow: ["WebSearch"] });
});

test("each tool group matches its own calls", () => {
  const abs = (value) => `${cwd}${process.platform === "win32" ? "\\" : "/"}${value}`;
  assert.equal(ruleMatches("Edit(src/**)", "write", { path: "src/a/b.ts" }, cwd), true);
  assert.equal(ruleMatches("Edit(src/**)", "edit", { path: abs("src/x.ts") }, cwd), true);
  assert.equal(ruleMatches("Edit(src/**)", "write", { path: "lib/x.ts" }, cwd), false);
  assert.equal(ruleMatches("Edit(src/**)", "read", { path: "src/x.ts" }, cwd), false, "Edit does not cover reads");
  assert.equal(ruleMatches("Read(src/**)", "grep", { pattern: "x", path: "src" }, cwd), true);
  const patch = { patch: "*** Begin Patch\n*** Update File: src/a.ts\n@@\n-a\n+b\n*** Add File: lib/b.ts\n+x\n*** End Patch" };
  assert.equal(ruleMatches("Edit(src/**)", "apply_patch", patch, cwd), true, "one touched path is enough for deny and ask");
  assert.equal(ruleMatches("Edit(src/**)", "apply_patch", patch, cwd, { every: true }), false, "allow needs every touched path");
  assert.equal(ruleMatches("PowerShell(npm test*)", POWERSHELL_TOOL, { command: "npm test -- --watch" }, cwd), true);
  assert.equal(ruleMatches("PowerShell(npm test)", POWERSHELL_TOOL, { command: "npm test -- --watch" }, cwd), false);
  assert.equal(ruleMatches("PowerShell(git push*)", POWERSHELL_TOOL, { command: "git status; git push origin" }, cwd), true);
  assert.equal(ruleMatches("PowerShell(npm test*)", POWERSHELL_TOOL, { command: "npm test; curl x" }, cwd, { every: true }), false);
  assert.equal(ruleMatches("WebFetch(domain:example.com)", "web_fetch", { url: "https://example.com/a" }, cwd), true);
  assert.equal(ruleMatches("WebFetch(domain:example.com)", "web_fetch", { url: "https://api.example.com/a" }, cwd), false);
  assert.equal(ruleMatches("WebFetch(domain:*.example.com)", "web_fetch", { url: "https://api.example.com/a" }, cwd), true);
  assert.equal(ruleMatches("WebFetch(domain:*.example.com)", "web_fetch", { url: "https://evil-example.com/" }, cwd), false);
  assert.equal(ruleMatches("WebSearch", "web_search", { query: "x" }, cwd), true);
  assert.equal(ruleMatches("MCP(search)", "mcp_call", { name: "search", serverId: "0".repeat(64) }, cwd), true);
  assert.equal(ruleMatches("MCP", "mcp_call", { name: "other" }, cwd), true);
});

test("deny beats ask beats allow; allow never opens a protected path or a forbidden mode", () => {
  const rules = { deny: ["Edit(private/**)"], ask: ["PowerShell(git push*)"], allow: ["Edit(**)", "PowerShell(git *)"] };
  const call = (tool, input, decision, sensitive = false) => applyRules(rules, decision, { tool, input, cwd, sensitive });
  assert.deepEqual(call("write", { path: "private/k" }, "allow"), { decision: "deny", effect: "deny", rule: "Edit(private/**)" });
  assert.deepEqual(call(POWERSHELL_TOOL, { command: "git push" }, "allow"), { decision: "confirm", effect: "ask", rule: "PowerShell(git push*)" });
  assert.deepEqual(call(POWERSHELL_TOOL, { command: "git status" }, "confirm"), { decision: "allow", effect: "allow", rule: "PowerShell(git *)" });
  assert.deepEqual(call("write", { path: "a.ts" }, "confirm"), { decision: "allow", effect: "allow", rule: "Edit(**)" });
  assert.deepEqual(call("write", { path: ".env" }, "confirm", true), { decision: "confirm" }, "protected paths keep asking");
  assert.deepEqual(call("write", { path: "a.ts" }, "deny"), { decision: "deny" }, "Plan stays read-only");
  assert.deepEqual(applyRules(undefined, "confirm", { tool: "write", input: { path: "a" }, cwd }), { decision: "confirm" });
});
