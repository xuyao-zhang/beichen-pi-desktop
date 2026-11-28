/**
 * Small, dependency-free, line-oriented syntax tokenizer for review surfaces
 * (Diff rows and fenced Markdown code). It favours predictable, fast output on
 * a single line over full grammar accuracy: every character of the input is
 * returned exactly once, in order, so the rendered text is byte-identical.
 */
export type SyntaxTokenType = "keyword" | "string" | "number" | "comment" | "function" | "type" | "constant";
export interface SyntaxToken { text: string; type?: SyntaxTokenType }

interface Grammar {
  keywords: Set<string>;
  constants: Set<string>;
  line: string[];
  block?: [string, string];
  strings: string;
  types: boolean;
  caseInsensitive?: boolean;
}

const words = (value: string) => new Set(value.split(/\s+/).filter(Boolean));
const C_CONSTANTS = words("true false null undefined NaN Infinity this super self nullptr None True False nil");
const JS = words(`as async await break case catch class const continue debugger default delete do else enum export extends
  finally for from function get if implements import in instanceof interface let new of package private protected public
  readonly return satisfies set static switch throw try type typeof var void while with yield keyof declare abstract namespace module`);

const GRAMMARS: Record<string, Grammar> = {
  js: { keywords: JS, constants: C_CONSTANTS, line: ["//"], block: ["/*", "*/"], strings: "'\"`", types: true },
  json: { keywords: words(""), constants: words("true false null"), line: [], strings: "\"", types: false },
  css: { keywords: words("@media @import @supports @layer @keyframes @font-face @container !important from to"), constants: words("inherit initial unset none auto"),
    line: [], block: ["/*", "*/"], strings: "'\"", types: false },
  py: { keywords: words(`and as assert async await break class continue def del elif else except finally for from global if import in is
    lambda nonlocal not or pass raise return try while with yield match case`), constants: words("True False None self cls"), line: ["#"], strings: "'\"", types: true },
  sh: { keywords: words("if then else elif fi for while do done case esac in function return export local set unset echo exit source"),
    constants: words("true false"), line: ["#"], strings: "'\"", types: false },
  ps1: { keywords: words("if else elseif foreach for while do until switch function param return throw try catch finally begin process end filter"),
    constants: words("$true $false $null"), line: ["#"], block: ["<#", "#>"], strings: "'\"", types: false, caseInsensitive: true },
  rust: { keywords: words(`as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref
    return static struct trait type unsafe use where while`), constants: words("true false self Self None Some Ok Err"), line: ["//"], block: ["/*", "*/"], strings: "\"", types: true },
  go: { keywords: words("break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var"),
    constants: words("true false nil iota"), line: ["//"], block: ["/*", "*/"], strings: "\"'`", types: true },
  c: { keywords: words(`auto break case catch char class const constexpr continue default delete do double else enum explicit extern final float for friend
    goto if inline int long namespace new operator override private protected public return short signed sizeof static struct switch template throw
    try typedef typename union unsigned using virtual void volatile while bool var val fun when is object interface package import extends implements
    abstract async await base event foreach in internal lock out params readonly ref sealed string`), constants: C_CONSTANTS,
    line: ["//"], block: ["/*", "*/"], strings: "'\"", types: true },
  yaml: { keywords: words(""), constants: words("true false null yes no on off"), line: ["#"], strings: "'\"", types: false },
  sql: { keywords: words(`select from where and or not insert into values update set delete create table index view drop alter add join left right inner
    outer on as group by order having limit offset union all distinct case when then else end primary key foreign references default`),
    constants: words("null true false"), line: ["--"], block: ["/*", "*/"], strings: "'\"", types: false, caseInsensitive: true },
};

const EXTENSIONS: Record<string, keyof typeof GRAMMARS> = {
  js: "js", jsx: "js", mjs: "js", cjs: "js", ts: "js", tsx: "js", mts: "js", cts: "js", javascript: "js", typescript: "js",
  json: "json", jsonc: "js", json5: "js", css: "css", scss: "css", less: "css", py: "py", python: "py", pyi: "py",
  sh: "sh", bash: "sh", zsh: "sh", shell: "sh", ps1: "ps1", psm1: "ps1", powershell: "ps1", pwsh: "ps1",
  rs: "rust", rust: "rust", go: "go", golang: "go", c: "c", h: "c", cc: "c", cpp: "c", hpp: "c", cxx: "c", cs: "c", csharp: "c",
  java: "c", kt: "c", kts: "c", kotlin: "c", swift: "c", dart: "c", scala: "c", yml: "yaml", yaml: "yaml", toml: "yaml", ini: "yaml",
  sql: "sql",
};

/** Grammar key for a file path or a fenced-code info string, or undefined for plain text. */
export function syntaxLanguage(pathOrInfo: string | undefined) {
  if (!pathOrInfo) return undefined;
  const value = pathOrInfo.trim().toLowerCase();
  const info = /^language-([\w+#-]+)/.exec(value)?.[1] ?? value;
  const key = info.includes(".") || info.includes("/") || info.includes("\\") ? info.split(/[\\/]/).pop()?.split(".").pop() ?? "" : info;
  return EXTENSIONS[key];
}

const IDENTIFIER = /[A-Za-z_$@][\w$]*/y;
const DASHED_IDENTIFIER = /[A-Za-z_$@-][\w$-]*/y;
const NUMBER = /(?:0[xX][\da-fA-F_]+|0[bB][01_]+|(?:\d[\d_]*)?\.?\d[\d_]*(?:[eE][+-]?\d+)?)[nNfFuUlL]*/y;

export function tokenizeLine(line: string, language: string | undefined): SyntaxToken[] {
  const grammar = language ? GRAMMARS[language] : undefined;
  if (!grammar || !line) return [{ text: line }];
  const tokens: SyntaxToken[] = [];
  let plain = "";
  const push = (text: string, type?: SyntaxTokenType) => {
    if (!text) return;
    if (!type) { plain += text; return; }
    if (plain) { tokens.push({ text: plain }); plain = ""; }
    tokens.push({ text, type });
  };
  let index = 0;
  while (index < line.length) {
    const rest = line.slice(index);
    const lineComment = grammar.line.find((marker) => rest.startsWith(marker));
    if (lineComment) { push(rest, "comment"); break; }
    if (grammar.block && rest.startsWith(grammar.block[0])) {
      const close = line.indexOf(grammar.block[1], index + grammar.block[0].length);
      const end = close < 0 ? line.length : close + grammar.block[1].length;
      push(line.slice(index, end), "comment");
      index = end;
      continue;
    }
    const char = line[index];
    if (grammar.strings.includes(char)) {
      let end = index + 1;
      while (end < line.length && line[end] !== char) end += line[end] === "\\" ? 2 : 1;
      end = Math.min(line.length, end + 1);
      push(line.slice(index, end), "string");
      index = end;
      continue;
    }
    if (/\d/.test(char) || (char === "." && /\d/.test(line[index + 1] ?? ""))) {
      const previous = line[index - 1] ?? "";
      NUMBER.lastIndex = index;
      const match = !/[\w$]/.test(previous) ? NUMBER.exec(line) : null;
      if (match && match[0]) {
        push(match[0], "number");
        index += match[0].length;
        continue;
      }
    }
    const pattern = language === "css" || language === "yaml" ? DASHED_IDENTIFIER : IDENTIFIER;
    pattern.lastIndex = index;
    const word = /[A-Za-z_$@]/.test(char) && !/[\w$]/.test(line[index - 1] ?? "") ? pattern.exec(line)?.[0] : undefined;
    if (word) {
      const lookup = grammar.caseInsensitive ? word.toLowerCase() : word;
      const next = line.slice(index + word.length).match(/^\s*(\S)/)?.[1];
      const type: SyntaxTokenType | undefined = grammar.keywords.has(lookup) ? "keyword"
        : grammar.constants.has(lookup) ? "constant"
          : next === "(" ? "function"
            : grammar.types && /^[A-Z][a-z0-9]+[A-Za-z0-9]*$/.test(word) ? "type" : undefined;
      push(word, type);
      index += word.length;
      continue;
    }
    push(char);
    index += 1;
  }
  if (plain) tokens.push({ text: plain });
  return tokens;
}
