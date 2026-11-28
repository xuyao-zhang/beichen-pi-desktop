/**
 * Markdown adapter over the shared review tokenizer (src/syntaxTokens.ts),
 * the same engine the Diff uses. Fenced code keeps a calmer palette than the
 * Diff: properties, operators and punctuation stay plain text. Every
 * character of the input is returned exactly once, in order, so the rendered
 * text is byte-identical.
 */
import { tokenizeLine as tokenizeSource, type LexState, type SyntaxKind, type SyntaxLanguage } from "./syntaxTokens.ts";

export type SyntaxTokenType = "keyword" | "string" | "number" | "comment" | "function" | "type" | "constant";
export interface SyntaxToken { text: string; type?: SyntaxTokenType }

// Fence keys (kept stable for callers) and the engine grammar each one uses.
const ENGINE: Record<string, SyntaxLanguage> = {
  js: "js", json: "json", css: "css", py: "python", sh: "shell", ps1: "powershell", rust: "rust", go: "go", c: "clike",
  yaml: "config", sql: "sql", markup: "markup", ruby: "ruby",
};

const EXTENSIONS: Record<string, keyof typeof ENGINE> = {
  js: "js", jsx: "js", mjs: "js", cjs: "js", ts: "js", tsx: "js", mts: "js", cts: "js", javascript: "js", typescript: "js",
  json: "json", jsonc: "js", json5: "js", css: "css", scss: "css", less: "css", py: "py", python: "py", pyi: "py",
  sh: "sh", bash: "sh", zsh: "sh", shell: "sh", console: "sh", ps1: "ps1", psm1: "ps1", powershell: "ps1", pwsh: "ps1",
  rs: "rust", rust: "rust", go: "go", golang: "go", c: "c", h: "c", cc: "c", cpp: "c", hpp: "c", cxx: "c", cs: "c", csharp: "c",
  java: "c", kt: "c", kts: "c", kotlin: "c", swift: "c", dart: "c", scala: "c", php: "c", yml: "yaml", yaml: "yaml", toml: "yaml", ini: "yaml",
  sql: "sql", html: "markup", htm: "markup", xml: "markup", svg: "markup", vue: "markup", rb: "ruby", ruby: "ruby",
};

// Diff-only kinds map onto the Markdown palette or stay plain.
const TYPES: Partial<Record<SyntaxKind, SyntaxTokenType>> = {
  keyword: "keyword", constant: "constant", string: "string", number: "number", comment: "comment", function: "function", type: "type",
  tag: "keyword", attribute: "type",
};

/** Grammar key for a file path or a fenced-code info string, or undefined for plain text. */
export function syntaxLanguage(pathOrInfo: string | undefined) {
  if (!pathOrInfo) return undefined;
  const value = pathOrInfo.trim().toLowerCase();
  const info = /^language-([\w+#-]+)/.exec(value)?.[1] ?? value;
  const key = info.includes(".") || info.includes("/") || info.includes("\\") ? info.split(/[\\/]/).pop()?.split(".").pop() ?? "" : info;
  return EXTENSIONS[key];
}

function adapt(line: string, language: string | undefined, state: LexState): { tokens: SyntaxToken[]; state: LexState } {
  const engine = language ? ENGINE[language] : undefined;
  if (!engine || !line) return { tokens: [{ text: line }], state };
  const result = tokenizeSource(line, engine, state);
  const tokens: SyntaxToken[] = [];
  for (const token of result.tokens) {
    const type = token.kind ? TYPES[token.kind] : undefined;
    const last = tokens[tokens.length - 1];
    if (last && last.type === type) last.text += token.text;
    else tokens.push(type ? { text: token.text, type } : { text: token.text });
  }
  return { tokens, state: result.state };
}

/** Tokenizes one line on its own. */
export function tokenizeLine(line: string, language: string | undefined): SyntaxToken[] {
  return adapt(line, language, 0).tokens;
}

/** Tokenizes a whole fenced block, so a comment or string opened on one line continues on the next. */
export function tokenizeBlock(text: string, language: string | undefined): SyntaxToken[][] {
  let state: LexState = 0;
  return text.split("\n").map((line) => {
    const result = adapt(line, language, state);
    state = result.state;
    return result.tokens;
  });
}
