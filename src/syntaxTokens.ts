// The one dependency-free lexical tokenizer for review surfaces: Diff rows
// (src/diffSyntax.ts) and fenced Markdown code (src/syntaxHighlight.ts) are
// thin adapters over it. Each line is tokenized on its own with a small
// carried state (block comment, template literal, triple-quoted string or
// markup comment), so a caller can tokenize only the rows it mounts, and the
// concatenated token text is always exactly the original line.
//
// Importers: keep this module out of the initial render bundle. Both adapters
// are only reached from lazily loaded chunks (Markdown and the review panel).

export type SyntaxKind = "keyword" | "constant" | "string" | "comment" | "number" | "type" | "function" | "property" | "tag" | "attribute" | "operator";
export interface SyntaxToken { text: string; kind?: SyntaxKind }
export type SyntaxLanguage = "js" | "json" | "css" | "markup" | "python" | "rust" | "go" | "clike" | "shell" | "powershell" | "config" | "markdown" | "sql" | "ruby";
/** 0 normal, 1 block comment, 2 template literal, 3 triple double quote, 4 triple single quote, 5 markup comment. */
export type LexState = 0 | 1 | 2 | 3 | 4 | 5;

const words = (text: string) => new Set(text.split(/\s+/).filter(Boolean));
const JS = words(`abstract as async await break case catch class const constructor continue debugger declare default delete do else enum export
  extends finally for from function get if implements import in infer instanceof interface is keyof let module namespace new of override package
  private protected public readonly return satisfies set static switch throw try type typeof unique var void while with yield`);
const JS_CONSTANTS = words("true false null undefined NaN Infinity this super");
const PYTHON = words("and as assert async await break case class continue def del elif else except finally for from global if import in is lambda match nonlocal not or pass raise return try while with yield");
const PYTHON_CONSTANTS = words("True False None self cls");
const RUST = words("as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return static struct super trait type unsafe use where while");
const RUST_CONSTANTS = words("true false self Self None Some Ok Err");
const GO = words("break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var");
const GO_CONSTANTS = words("true false nil iota");
const CLIKE = words(`abstract auto bool boolean break byte case catch char class const constexpr continue default delete do double else enum explicit extends
  extern final finally float for friend fun goto if implements import inline int interface internal let long namespace new object operator override package
  private protected public readonly register return sealed short signed sizeof static struct switch template throw throws try typedef typename union
  unsigned using val var virtual void volatile when while`);
const CLIKE_CONSTANTS = words("true false null nullptr this super self nil");
const SHELL = words("case do done elif else esac export fi for function if in local readonly return select then until while");
const SHELL_CONSTANTS = words("true false");
const POWERSHELL = words("begin break catch class continue data do dynamicparam else elseif end enum exit filter finally for foreach function if in param process return switch throw trap try until using while");
const POWERSHELL_CONSTANTS = words("$true $false $null");
const RUBY = words("BEGIN END alias and begin break case class def defined? do else elsif end ensure for if in module next not or redo rescue retry return super then undef unless until when while yield");
const RUBY_CONSTANTS = words("true false nil self");
const SQL = words(`add all alter and as asc between by case check column constraint create cross default delete desc distinct drop else end exists foreign from
  full group having in index inner insert into is join key left like limit not on or order outer primary references right select set table then union
  unique update values view when where with`);
const SQL_CONSTANTS = words("null true false");
// JSON literals keep the keyword color the Diff has always used for them.
const DATA_CONSTANTS = words("true false null yes no on off");
const CSS_CONSTANTS = words("inherit initial unset revert none auto transparent currentcolor");

interface Grammar {
  keywords: Set<string>;
  constants: Set<string>;
  line?: string[];
  block?: [string, string];
  quotes: string;
  template?: boolean;
  triple?: boolean;
  types?: boolean;
  variables?: string;
  caseless?: boolean;
}

const GRAMMARS: Partial<Record<SyntaxLanguage, Grammar>> = {
  js: { keywords: JS, constants: JS_CONSTANTS, line: ["//"], block: ["/*", "*/"], quotes: "\"'", template: true, types: true },
  rust: { keywords: RUST, constants: RUST_CONSTANTS, line: ["//"], block: ["/*", "*/"], quotes: "\"", types: true },
  go: { keywords: GO, constants: GO_CONSTANTS, line: ["//"], block: ["/*", "*/"], quotes: "\"'", template: true, types: true },
  clike: { keywords: CLIKE, constants: CLIKE_CONSTANTS, line: ["//"], block: ["/*", "*/"], quotes: "\"'", types: true },
  python: { keywords: PYTHON, constants: PYTHON_CONSTANTS, line: ["#"], quotes: "\"'", triple: true, types: true },
  ruby: { keywords: RUBY, constants: RUBY_CONSTANTS, line: ["#"], quotes: "\"'", types: true, variables: "@$" },
  shell: { keywords: SHELL, constants: SHELL_CONSTANTS, line: ["#"], quotes: "\"'", variables: "$" },
  powershell: { keywords: POWERSHELL, constants: POWERSHELL_CONSTANTS, line: ["#"], block: ["<#", "#>"], quotes: "\"'", variables: "$", caseless: true },
  sql: { keywords: SQL, constants: SQL_CONSTANTS, line: ["--"], block: ["/*", "*/"], quotes: "'\"", caseless: true },
};

const EXTENSIONS: Record<string, SyntaxLanguage> = {
  ts: "js", tsx: "js", mts: "js", cts: "js", js: "js", jsx: "js", mjs: "js", cjs: "js",
  json: "json", jsonc: "json", json5: "json", webmanifest: "json",
  css: "css", scss: "css", less: "css",
  html: "markup", htm: "markup", xml: "markup", svg: "markup", vue: "markup", xaml: "markup", csproj: "markup", plist: "markup",
  py: "python", pyi: "python", rs: "rust", go: "go", rb: "ruby",
  java: "clike", kt: "clike", kts: "clike", scala: "clike", cs: "clike", c: "clike", h: "clike", cc: "clike", cpp: "clike",
  hpp: "clike", cxx: "clike", swift: "clike", dart: "clike", php: "clike", m: "clike",
  sh: "shell", bash: "shell", zsh: "shell", ps1: "powershell", psm1: "powershell", psd1: "powershell",
  yml: "config", yaml: "config", toml: "config", ini: "config", cfg: "config", conf: "config", properties: "config", env: "config",
  md: "markdown", markdown: "markdown", sql: "sql",
};

const NAMES: Record<string, SyntaxLanguage> = { dockerfile: "shell", makefile: "shell", ".gitignore": "config", ".gitattributes": "config", ".editorconfig": "config" };

/** Language of a reviewed file, from its name or extension. */
export function fileLanguage(file: string): SyntaxLanguage | undefined {
  const name = file.split(/[\\/]/).pop()?.toLowerCase() ?? "";
  if (NAMES[name]) return NAMES[name];
  if (name.startsWith(".env")) return "config";
  const dot = name.lastIndexOf(".");
  return dot > 0 || (dot === 0 && name.length > 1) ? EXTENSIONS[name.slice(dot + 1)] : undefined;
}

const IDENT_START = /[A-Za-z_$À-￿]/;
const IDENT = /[\w$À-￿]/;
const DIGIT = /[0-9]/;
const NUMBER = /[\w.]/;
const OPERATOR = /[=+\-*/%!<>&|^~?:]/;

class Builder {
  tokens: SyntaxToken[] = [];
  push(text: string, kind?: SyntaxKind) {
    if (!text) return;
    const last = this.tokens[this.tokens.length - 1];
    if (last && last.kind === kind) last.text += text;
    else this.tokens.push(kind ? { text, kind } : { text });
  }
}

function closeQuote(text: string, from: number, quote: string) {
  for (let index = from; index < text.length; index += 1) {
    if (text[index] === "\\") index += 1;
    else if (text.startsWith(quote, index)) return index + quote.length;
  }
  return -1;
}

function nextVisible(text: string, from: number) {
  let index = from;
  while (index < text.length && (text[index] === " " || text[index] === "\t")) index += 1;
  return text[index];
}

function code(text: string, grammar: Grammar, start: LexState): { tokens: SyntaxToken[]; state: LexState } {
  const out = new Builder();
  let index = 0;
  let state: LexState = 0;
  // Finish a construct carried over from the previous line first.
  let carriedEnd: number | undefined;
  let carriedKind: SyntaxKind = "string";
  if (start === 1 && grammar.block) {
    const close = text.indexOf(grammar.block[1]);
    carriedEnd = close === -1 ? -1 : close + grammar.block[1].length;
    carriedKind = "comment";
  } else if (start === 2 && grammar.template) carriedEnd = closeQuote(text, 0, "`");
  else if ((start === 3 || start === 4) && grammar.triple) carriedEnd = closeQuote(text, 0, start === 3 ? "\"\"\"" : "'''");
  if (carriedEnd === -1) return { tokens: [{ text, kind: carriedKind }], state: start };
  if (carriedEnd !== undefined) {
    out.push(text.slice(0, carriedEnd), carriedKind);
    index = carriedEnd;
  }
  while (index < text.length) {
    const char = text[index];
    const rest = (prefix: string) => grammar.caseless ? text.slice(index, index + prefix.length).toLowerCase() === prefix : text.startsWith(prefix, index);
    if (grammar.line?.some((prefix) => rest(prefix) && (prefix !== "#" || index === 0 || /\s/.test(text[index - 1]) || grammar !== GRAMMARS.shell))) {
      out.push(text.slice(index), "comment");
      break;
    }
    if (grammar.block && rest(grammar.block[0])) {
      const close = text.indexOf(grammar.block[1], index + grammar.block[0].length);
      if (close === -1) { out.push(text.slice(index), "comment"); state = 1; break; }
      out.push(text.slice(index, close + grammar.block[1].length), "comment");
      index = close + grammar.block[1].length;
      continue;
    }
    if (grammar.triple && (rest("\"\"\"") || rest("'''"))) {
      const quote = text.slice(index, index + 3);
      const close = closeQuote(text, index + 3, quote);
      if (close === -1) { out.push(text.slice(index), "string"); state = quote === "\"\"\"" ? 3 : 4; break; }
      out.push(text.slice(index, close), "string");
      index = close;
      continue;
    }
    if (grammar.template && char === "`") {
      const close = closeQuote(text, index + 1, "`");
      if (close === -1) { out.push(text.slice(index), "string"); state = 2; break; }
      out.push(text.slice(index, close), "string");
      index = close;
      continue;
    }
    if (grammar.quotes.includes(char)) {
      const close = closeQuote(text, index + 1, char);
      const end = close === -1 ? text.length : close;
      out.push(text.slice(index, end), "string");
      index = end;
      continue;
    }
    if (grammar.variables?.includes(char) && index + 1 < text.length && IDENT_START.test(text[index + 1] === "{" ? text[index + 2] ?? "" : text[index + 1])) {
      let end = index + 1;
      if (text[end] === "{") { const close = text.indexOf("}", end); end = close === -1 ? text.length : close + 1; }
      else while (end < text.length && IDENT.test(text[end])) end += 1;
      const variable = text.slice(index, end);
      out.push(variable, grammar.constants.has(grammar.caseless ? variable.toLowerCase() : variable) ? "constant" : "property");
      index = end;
      continue;
    }
    if (DIGIT.test(char) || (char === "." && DIGIT.test(text[index + 1] ?? ""))) {
      if (index > 0 && IDENT.test(text[index - 1])) { out.push(char); index += 1; continue; }
      let end = index + 1;
      while (end < text.length && (NUMBER.test(text[end]) || ((text[end] === "+" || text[end] === "-") && /[eE]/.test(text[end - 1]) && !/^0[xX]/.test(text.slice(index, end))))) end += 1;
      out.push(text.slice(index, end), "number");
      index = end;
      continue;
    }
    if (IDENT_START.test(char)) {
      let end = index + 1;
      while (end < text.length && IDENT.test(text[end])) end += 1;
      const word = text.slice(index, end);
      const key = grammar.caseless ? word.toLowerCase() : word;
      const after = nextVisible(text, end);
      const kind: SyntaxKind | undefined = grammar.keywords.has(key) ? "keyword"
        : grammar.constants.has(key) ? "constant"
          : after === "(" ? "function"
            : grammar.types && /^[A-Z][a-z0-9]/.test(word) ? "type"
              : text[index - 1] === "." ? "property" : undefined;
      out.push(word, kind);
      index = end;
      continue;
    }
    out.push(char, OPERATOR.test(char) ? "operator" : undefined);
    index += 1;
  }
  return { tokens: out.tokens, state };
}

function json(text: string): SyntaxToken[] {
  const out = new Builder();
  let index = 0;
  while (index < text.length) {
    const char = text[index];
    if (char === "\"") {
      const close = closeQuote(text, index + 1, "\"");
      const end = close === -1 ? text.length : close;
      out.push(text.slice(index, end), nextVisible(text, end) === ":" ? "property" : "string");
      index = end;
    } else if (char === "/" && text[index + 1] === "/") {
      out.push(text.slice(index), "comment");
      break;
    } else if (/[-0-9]/.test(char) && !IDENT.test(text[index - 1] ?? "")) {
      let end = index + 1;
      while (end < text.length && /[0-9.eE+-]/.test(text[end])) end += 1;
      out.push(text.slice(index, end), "number");
      index = end;
    } else if (/[a-z]/.test(char)) {
      let end = index + 1;
      while (end < text.length && /[a-z]/.test(text[end])) end += 1;
      const word = text.slice(index, end);
      out.push(word, DATA_CONSTANTS.has(word) ? "keyword" : undefined);
      index = end;
    } else {
      out.push(char);
      index += 1;
    }
  }
  return out.tokens;
}

function css(text: string, start: LexState): { tokens: SyntaxToken[]; state: LexState } {
  const out = new Builder();
  let index = 0;
  let state: LexState = start === 1 ? 1 : 0;
  if (state === 1) {
    const close = text.indexOf("*/");
    if (close === -1) return { tokens: [{ text, kind: "comment" }], state: 1 };
    out.push(text.slice(0, close + 2), "comment");
    index = close + 2;
    state = 0;
  }
  while (index < text.length) {
    const char = text[index];
    if (text.startsWith("/*", index)) {
      const close = text.indexOf("*/", index + 2);
      if (close === -1) { out.push(text.slice(index), "comment"); state = 1; break; }
      out.push(text.slice(index, close + 2), "comment");
      index = close + 2;
    } else if (text.startsWith("//", index) && (index === 0 || /\s/.test(text[index - 1]))) {
      out.push(text.slice(index), "comment");
      break;
    } else if (char === "\"" || char === "'") {
      const close = closeQuote(text, index + 1, char);
      const end = close === -1 ? text.length : close;
      out.push(text.slice(index, end), "string");
      index = end;
    } else if (char === "@" || (char === "#" && /[0-9a-fA-F]/.test(text[index + 1] ?? "") && /[:\s,(]/.test(text.slice(0, index).trimEnd().slice(-1) || ":"))) {
      let end = index + 1;
      while (end < text.length && /[\w-]/.test(text[end])) end += 1;
      out.push(text.slice(index, end), char === "@" ? "keyword" : "number");
      index = end;
    } else if ((DIGIT.test(char) || (char === "." && DIGIT.test(text[index + 1] ?? ""))) && !/[\w-]/.test(text[index - 1] ?? "")) {
      // The magnitude is the number; a unit such as px, em or % stays plain.
      let end = index + 1;
      while (end < text.length && /[\d.]/.test(text[end])) end += 1;
      out.push(text.slice(index, end), "number");
      index = end;
      let unit = index;
      while (unit < text.length && /[A-Za-z%]/.test(text[unit])) unit += 1;
      out.push(text.slice(index, unit));
      index = unit;
    } else if (/[A-Za-z_-]/.test(char)) {
      let end = index + 1;
      while (end < text.length && /[\w-]/.test(text[end])) end += 1;
      const word = text.slice(index, end);
      const after = nextVisible(text, end);
      const kind = after === ":" && !/[a-z-]+\s*:\s*[a-z-]+\s*[{,]/.test(text.slice(index)) ? "property" : after === "(" ? "function"
        : CSS_CONSTANTS.has(word.toLowerCase()) ? "constant" : undefined;
      out.push(word, kind);
      index = end;
    } else {
      out.push(char, /[{}:;]/.test(char) ? "operator" : undefined);
      index += 1;
    }
  }
  return { tokens: out.tokens, state };
}

function markup(text: string, start: LexState): { tokens: SyntaxToken[]; state: LexState } {
  const out = new Builder();
  let index = 0;
  let state: LexState = start === 5 ? 5 : 0;
  if (state === 5) {
    const close = text.indexOf("-->");
    if (close === -1) return { tokens: [{ text, kind: "comment" }], state: 5 };
    out.push(text.slice(0, close + 3), "comment");
    index = close + 3;
    state = 0;
  }
  while (index < text.length) {
    if (text.startsWith("<!--", index)) {
      const close = text.indexOf("-->", index + 4);
      if (close === -1) { out.push(text.slice(index), "comment"); state = 5; break; }
      out.push(text.slice(index, close + 3), "comment");
      index = close + 3;
      continue;
    }
    const tag = /^<\/?[A-Za-z][\w:.-]*/.exec(text.slice(index));
    if (!tag) {
      const next = text.indexOf("<", index + 1);
      const end = next === -1 ? text.length : next;
      out.push(text.slice(index, end));
      index = end;
      continue;
    }
    out.push(tag[0], "tag");
    index += tag[0].length;
    while (index < text.length && text[index] !== ">") {
      const char = text[index];
      if (char === "\"" || char === "'") {
        const close = text.indexOf(char, index + 1);
        const end = close === -1 ? text.length : close + 1;
        out.push(text.slice(index, end), "string");
        index = end;
      } else if (/[A-Za-z_:@#-]/.test(char)) {
        let end = index + 1;
        while (end < text.length && /[\w:.@#-]/.test(text[end])) end += 1;
        out.push(text.slice(index, end), "attribute");
        index = end;
      } else if (char === "/" && text[index + 1] === ">") {
        break;
      } else {
        out.push(char, char === "=" ? "operator" : undefined);
        index += 1;
      }
    }
    const close = text.startsWith("/>", index) ? "/>" : text[index] === ">" ? ">" : "";
    out.push(close, "tag");
    index += close.length;
  }
  return { tokens: out.tokens, state };
}

function config(text: string): SyntaxToken[] {
  const out = new Builder();
  const trimmed = text.trimStart();
  const indent = text.slice(0, text.length - trimmed.length);
  out.push(indent);
  if (/^[#;]/.test(trimmed)) { out.push(trimmed, "comment"); return out.tokens; }
  if (/^\[[^\]]*\]\s*$/.test(trimmed)) { out.push(trimmed, "type"); return out.tokens; }
  const key = /^(-\s+)?([\w."'@/-]+)(\s*[:=])/.exec(trimmed);
  let rest = trimmed;
  if (key) {
    if (key[1]) out.push(key[1], "operator");
    out.push(key[2], "property");
    out.push(key[3], "operator");
    rest = trimmed.slice(key[0].length);
  } else if (/^-\s/.test(trimmed)) {
    out.push(trimmed.slice(0, 1), "operator");
    rest = trimmed.slice(1);
  }
  let index = 0;
  while (index < rest.length) {
    const char = rest[index];
    if (char === "#" && (index === 0 || /\s/.test(rest[index - 1]))) { out.push(rest.slice(index), "comment"); break; }
    if (char === "\"" || char === "'") {
      const close = closeQuote(rest, index + 1, char);
      const end = close === -1 ? rest.length : close;
      out.push(rest.slice(index, end), "string");
      index = end;
      continue;
    }
    const word = /^[\w.+-]+/.exec(rest.slice(index));
    if (word) {
      out.push(word[0], /^[-+]?\d[\d_.eE+-]*$/.test(word[0]) ? "number" : DATA_CONSTANTS.has(word[0].toLowerCase()) ? "constant" : undefined);
      index += word[0].length;
      continue;
    }
    out.push(char);
    index += 1;
  }
  return out.tokens;
}

function markdown(text: string): SyntaxToken[] {
  const out = new Builder();
  if (/^\s{0,3}#{1,6}(?:\s|$)/.test(text)) return [{ text, kind: "keyword" }];
  if (/^\s{0,3}>/.test(text)) return [{ text, kind: "comment" }];
  if (/^\s{0,3}(?:```|~~~)/.test(text)) return [{ text, kind: "string" }];
  const marker = /^(\s*)([-*+]|\d+[.)])(\s+)/.exec(text);
  let index = 0;
  if (marker) {
    out.push(marker[1]);
    out.push(marker[2], "operator");
    out.push(marker[3]);
    index = marker[0].length;
  }
  while (index < text.length) {
    if (text[index] === "`") {
      const close = text.indexOf("`", index + 1);
      const end = close === -1 ? text.length : close + 1;
      out.push(text.slice(index, end), "string");
      index = end;
      continue;
    }
    const link = /^\[[^\]]*\]\([^)]*\)/.exec(text.slice(index));
    if (link) { out.push(link[0], "attribute"); index += link[0].length; continue; }
    const strong = /^(\*\*|__)[^*_]+\1/.exec(text.slice(index));
    if (strong) { out.push(strong[0], "type"); index += strong[0].length; continue; }
    out.push(text[index]);
    index += 1;
  }
  return out.tokens;
}

/** Tokenizes one line, continuing a construct opened by an earlier line's returned state. */
export function tokenizeLine(text: string, language: SyntaxLanguage, state: LexState = 0): { tokens: SyntaxToken[]; state: LexState } {
  if (!text) return { tokens: [], state };
  if (language === "json") return { tokens: json(text), state: 0 };
  if (language === "css") return css(text, state);
  if (language === "markup") return markup(text, state);
  if (language === "config") return { tokens: config(text), state: 0 };
  if (language === "markdown") return { tokens: markdown(text), state: 0 };
  const grammar = GRAMMARS[language];
  return grammar ? code(text, grammar, state) : { tokens: [{ text }], state: 0 };
}

/** Tokenizes consecutive lines of one source, carrying the lexical state between them. */
export function tokenizeLines(lines: readonly string[], language: SyntaxLanguage): SyntaxToken[][] {
  let state: LexState = 0;
  return lines.map((line) => {
    const result = tokenizeLine(line, language, state);
    state = result.state;
    return result.tokens;
  });
}
