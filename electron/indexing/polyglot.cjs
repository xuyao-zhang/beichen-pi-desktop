"use strict";

const path = require("node:path");

const MAX_SYMBOLS_PER_FILE = 128;
const MAX_SYMBOL_NAME_LENGTH = 240;

const EXTENSION_LANGUAGE = new Map([
  [".py", "python"],
  [".pyi", "python"],
  [".rs", "rust"],
  [".go", "go"],
  [".c", "c"],
  [".h", "c"],
  [".cc", "cpp"],
  [".cpp", "cpp"],
  [".cxx", "cpp"],
  [".hh", "cpp"],
  [".hpp", "cpp"],
  [".hxx", "cpp"],
  [".cs", "csharp"],
  [".java", "java"],
  [".css", "css"],
  [".scss", "scss"],
  [".md", "markdown"],
  [".mdx", "markdown"],
]);

const SUPPORTED_POLYGLOT_LANGUAGES = Object.freeze([
  "python",
  "rust",
  "go",
  "c",
  "cpp",
  "csharp",
  "java",
  "css",
  "scss",
  "markdown",
]);

function polyglotLanguageFor(filename) {
  if (typeof filename !== "string" || !filename) return undefined;
  return EXTENSION_LANGUAGE.get(path.extname(filename).toLowerCase());
}

function addSymbol(output, seen, name, kind, line, column) {
  if (output.length >= MAX_SYMBOLS_PER_FILE) return false;
  if (typeof name !== "string") return true;
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > MAX_SYMBOL_NAME_LENGTH) return true;
  const key = `${kind}\0${trimmed}\0${line}\0${column}`;
  if (seen.has(key)) return true;
  seen.add(key);
  output.push({ name: trimmed, kind, line, column });
  return output.length < MAX_SYMBOLS_PER_FILE;
}

function maskRange(chars, start, end) {
  for (let i = start; i < end; i++) {
    if (chars[i] !== "\n" && chars[i] !== "\r") chars[i] = " ";
  }
}

function maskPython(content) {
  const chars = Array.from(content);
  const len = chars.length;
  let i = 0;
  while (i < len) {
    const ch = chars[i];
    if (ch === "#") {
      const start = i;
      while (i < len && chars[i] !== "\n") i++;
      maskRange(chars, start, i);
      continue;
    }
    if (ch === "\"" || ch === "'") {
      const triple = chars[i + 1] === ch && chars[i + 2] === ch;
      const start = i;
      i += triple ? 3 : 1;
      while (i < len) {
        if (chars[i] === "\\") {
          i += 2;
          continue;
        }
        if (triple) {
          if (chars[i] === ch && chars[i + 1] === ch && chars[i + 2] === ch) {
            i += 3;
            break;
          }
        } else if (chars[i] === ch || chars[i] === "\n") {
          if (chars[i] === ch) i++;
          break;
        }
        i++;
      }
      maskRange(chars, start, i);
      continue;
    }
    i++;
  }
  return chars.join("");
}

function maskRust(content) {
  const chars = Array.from(content);
  const len = chars.length;
  let i = 0;
  while (i < len) {
    const ch = chars[i];
    const next = chars[i + 1];
    if (ch === "/" && next === "/") {
      const start = i;
      while (i < len && chars[i] !== "\n") i++;
      maskRange(chars, start, i);
      continue;
    }
    if (ch === "/" && next === "*") {
      const start = i;
      let depth = 1;
      i += 2;
      while (i < len && depth > 0) {
        if (chars[i] === "/" && chars[i + 1] === "*") {
          depth++;
          i += 2;
        } else if (chars[i] === "*" && chars[i + 1] === "/") {
          depth--;
          i += 2;
        } else {
          i++;
        }
      }
      maskRange(chars, start, i);
      continue;
    }
    // Raw string: r"...", r#"..."#, br#"..."#
    if ((ch === "r" || (ch === "b" && next === "r")) && (i === 0 || !/[A-Za-z0-9_]/.test(chars[i - 1]))) {
      let j = ch === "b" ? i + 2 : i + 1;
      let hashes = 0;
      while (j < len && chars[j] === "#") {
        hashes++;
        j++;
      }
      if (chars[j] === "\"") {
        const start = i;
        i = j + 1;
        while (i < len) {
          if (chars[i] === "\"") {
            let k = i + 1;
            let matched = 0;
            while (matched < hashes && k < len && chars[k] === "#") {
              matched++;
              k++;
            }
            if (matched === hashes) {
              i = k;
              break;
            }
          }
          i++;
        }
        maskRange(chars, start, i);
        continue;
      }
    }
    if (ch === "\"") {
      const start = i;
      i++;
      while (i < len) {
        if (chars[i] === "\\") {
          i += 2;
          continue;
        }
        if (chars[i] === "\"") {
          i++;
          break;
        }
        i++;
      }
      maskRange(chars, start, i);
      continue;
    }
    if (ch === "'") {
      // Distinguish char literals ('a', '\n', '\x7f', '\u{1f}') from lifetimes ('a, 'static).
      if (chars[i + 1] === "\\") {
        const start = i;
        i += 2;
        while (i < len && chars[i] !== "'" && chars[i] !== "\n") i++;
        if (chars[i] === "'") {
          i++;
          maskRange(chars, start, i);
          continue;
        }
        i = start + 1;
        continue;
      }
      if (i + 2 < len && chars[i + 1] !== "'" && chars[i + 1] !== "\n" && chars[i + 2] === "'") {
        maskRange(chars, i, i + 3);
        i += 3;
        continue;
      }
    }
    i++;
  }
  return chars.join("");
}

function maskGo(content) {
  const chars = Array.from(content);
  const len = chars.length;
  let i = 0;
  while (i < len) {
    const ch = chars[i];
    const next = chars[i + 1];
    if (ch === "/" && next === "/") {
      const start = i;
      while (i < len && chars[i] !== "\n") i++;
      maskRange(chars, start, i);
      continue;
    }
    if (ch === "/" && next === "*") {
      const start = i;
      i += 2;
      while (i < len && !(chars[i] === "*" && chars[i + 1] === "/")) i++;
      i = Math.min(len, i + 2);
      maskRange(chars, start, i);
      continue;
    }
    if (ch === "`") {
      const start = i;
      i++;
      while (i < len && chars[i] !== "`") i++;
      if (i < len) i++;
      maskRange(chars, start, i);
      continue;
    }
    if (ch === "\"" || ch === "'") {
      const start = i;
      i++;
      while (i < len) {
        if (chars[i] === "\\") {
          i += 2;
          continue;
        }
        if (chars[i] === ch || chars[i] === "\n") {
          if (chars[i] === ch) i++;
          break;
        }
        i++;
      }
      maskRange(chars, start, i);
      continue;
    }
    i++;
  }
  return chars.join("");
}

function maskCFamily(content, language) {
  const chars = Array.from(content);
  const len = chars.length;
  let i = 0;
  while (i < len) {
    const ch = chars[i];
    const next = chars[i + 1];
    if (ch === "/" && next === "/") {
      const start = i;
      while (i < len && chars[i] !== "\n") i++;
      maskRange(chars, start, i);
      continue;
    }
    if (ch === "/" && next === "*") {
      const start = i;
      i += 2;
      while (i < len && !(chars[i] === "*" && chars[i + 1] === "/")) i++;
      i = Math.min(len, i + 2);
      maskRange(chars, start, i);
      continue;
    }
    // C# verbatim strings @"..."
    if (language === "csharp" && ch === "@" && next === "\"") {
      const start = i;
      i += 2;
      while (i < len) {
        if (chars[i] === "\"") {
          if (chars[i + 1] === "\"") {
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      maskRange(chars, start, i);
      continue;
    }
    // Java / C# triple-quoted text blocks """..."""
    if ((language === "java" || language === "csharp") && ch === "\"" && next === "\"" && chars[i + 2] === "\"") {
      const start = i;
      i += 3;
      while (i < len) {
        if (chars[i] === "\\" && language === "java") {
          i += 2;
          continue;
        }
        if (chars[i] === "\"" && chars[i + 1] === "\"" && chars[i + 2] === "\"") {
          i += 3;
          break;
        }
        i++;
      }
      maskRange(chars, start, i);
      continue;
    }
    // C++ raw strings R"delim(...)delim"
    if (language === "cpp" && ch === "R" && next === "\"" && (i === 0 || !/[A-Za-z0-9_]/.test(chars[i - 1]))) {
      let j = i + 2;
      let delim = "";
      while (j < len && chars[j] !== "(" && chars[j] !== "\n" && delim.length <= 16) {
        delim += chars[j];
        j++;
      }
      if (chars[j] === "(") {
        const start = i;
        const closing = ")" + delim + "\"";
        const endPos = content.indexOf(closing, j + 1);
        i = endPos >= 0 ? endPos + closing.length : len;
        maskRange(chars, start, i);
        continue;
      }
    }
    if (ch === "\"" || ch === "'") {
      const start = i;
      i++;
      while (i < len) {
        if (chars[i] === "\\") {
          i += 2;
          continue;
        }
        if (chars[i] === ch || chars[i] === "\n") {
          if (chars[i] === ch) i++;
          break;
        }
        i++;
      }
      maskRange(chars, start, i);
      continue;
    }
    i++;
  }
  return chars.join("");
}

function maskCss(content, allowLineComment) {
  const chars = Array.from(content);
  const len = chars.length;
  let i = 0;
  while (i < len) {
    const ch = chars[i];
    const next = chars[i + 1];
    if (allowLineComment && ch === "/" && next === "/") {
      const start = i;
      while (i < len && chars[i] !== "\n") i++;
      maskRange(chars, start, i);
      continue;
    }
    if (ch === "/" && next === "*") {
      const start = i;
      i += 2;
      while (i < len && !(chars[i] === "*" && chars[i + 1] === "/")) i++;
      i = Math.min(len, i + 2);
      maskRange(chars, start, i);
      continue;
    }
    if (ch === "\"" || ch === "'") {
      const start = i;
      i++;
      while (i < len) {
        if (chars[i] === "\\") {
          i += 2;
          continue;
        }
        if (chars[i] === ch || chars[i] === "\n") {
          if (chars[i] === ch) i++;
          break;
        }
        i++;
      }
      maskRange(chars, start, i);
      continue;
    }
    i++;
  }
  return chars.join("");
}

function indentWidth(prefix) {
  let width = 0;
  for (let i = 0; i < prefix.length; i++) width += prefix[i] === "\t" ? 4 : 1;
  return width;
}

function extractPython(content) {
  const lines = maskPython(content).split(/\r?\n/);
  const output = [];
  const seen = new Set();
  const classIndents = [];
  for (let idx = 0; idx < lines.length && output.length < MAX_SYMBOLS_PER_FILE; idx++) {
    const line = lines[idx];
    if (!line.trim()) continue;
    const leading = line.match(/^[ \t]*/)[0];
    const indent = indentWidth(leading);
    while (classIndents.length && indent <= classIndents[classIndents.length - 1]) {
      classIndents.pop();
    }
    const lineNo = idx + 1;
    const defMatch = /^([ \t]*(?:async[ \t]+)?def[ \t]+)([A-Za-z_][A-Za-z0-9_]*)[ \t]*\(/.exec(line);
    if (defMatch) {
      const kind = classIndents.length > 0 ? "method" : "function";
      addSymbol(output, seen, defMatch[2], kind, lineNo, defMatch[1].length + 1);
      continue;
    }
    const classMatch = /^([ \t]*class[ \t]+)([A-Za-z_][A-Za-z0-9_]*)\b/.exec(line);
    if (classMatch) {
      addSymbol(output, seen, classMatch[2], "class", lineNo, classMatch[1].length + 1);
      classIndents.push(indent);
      continue;
    }
    if (indent === 0) {
      const constMatch = /^(_?[A-Z][A-Z0-9_]{1,})[ \t]*(?::[^=\n]+)?=[ \t]*(?!=)/.exec(line);
      if (constMatch) {
        addSymbol(output, seen, constMatch[1], "constant", lineNo, 1);
      }
    }
  }
  return output;
}

function stripBalancedAngles(text) {
  let result = "";
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "<") {
      depth++;
    } else if (ch === ">") {
      if (depth > 0) depth--;
    } else if (depth === 0) {
      result += ch;
    }
  }
  return result;
}

function extractRust(content) {
  const lines = maskRust(content).split(/\r?\n/);
  const output = [];
  const seen = new Set();
  const vis = "(?:pub(?:\\s*\\([^)]*\\))?\\s+)?";
  const fnRe = new RegExp(`^(\\s*${vis}(?:default\\s+)?(?:const\\s+)?(?:async\\s+)?(?:unsafe\\s+)?(?:extern\\s+)?fn\\s+)([A-Za-z_][A-Za-z0-9_]*)`);
  const itemRe = new RegExp(`^(\\s*${vis}(?:unsafe\\s+)?)(struct|enum|trait|mod|type)\\s+([A-Za-z_][A-Za-z0-9_]*)`);
  const constRe = new RegExp(`^(\\s*${vis}(?:const|static)(?:\\s+mut)?\\s+)([A-Za-z_][A-Za-z0-9_]*)\\s*:`);
  const implRe = /^(\s*(?:unsafe\s+)?impl\b)(.*)$/;

  let braceDepth = 0;
  const memberBlocks = [];
  let pendingMemberBlock = false;

  for (let idx = 0; idx < lines.length && output.length < MAX_SYMBOLS_PER_FILE; idx++) {
    const line = lines[idx];
    const lineNo = idx + 1;

    const fnMatch = fnRe.exec(line);
    if (fnMatch) {
      const inMember = memberBlocks.length > 0 && braceDepth >= memberBlocks[memberBlocks.length - 1];
      addSymbol(output, seen, fnMatch[2], inMember ? "method" : "function", lineNo, fnMatch[1].length + 1);
    } else {
      const itemMatch = itemRe.exec(line);
      if (itemMatch) {
        const keyword = itemMatch[2];
        const kind = keyword === "mod" ? "module" : keyword;
        const nameOffset = line.indexOf(itemMatch[3], itemMatch[1].length + keyword.length);
        addSymbol(output, seen, itemMatch[3], kind, lineNo, nameOffset + 1);
        if (keyword === "trait") pendingMemberBlock = true;
      } else {
        const constMatch = constRe.exec(line);
        if (constMatch) {
          addSymbol(output, seen, constMatch[2], "constant", lineNo, constMatch[1].length + 1);
        } else {
          const implMatch = implRe.exec(line);
          if (implMatch) {
            pendingMemberBlock = true;
            let rest = implMatch[2];
            // Skip leading generic parameter list `<...>` right after `impl`
            const leadingSpaces = rest.match(/^\s*/)[0].length;
            let cursor = leadingSpaces;
            if (rest[cursor] === "<") {
              let depth = 0;
              while (cursor < rest.length) {
                if (rest[cursor] === "<") depth++;
                else if (rest[cursor] === ">") {
                  depth--;
                  if (depth === 0) {
                    cursor++;
                    break;
                  }
                }
                cursor++;
              }
            }
            const tail = rest.slice(cursor);
            const cutIdx = tail.search(/\{|\bwhere\b|;/);
            const headerRaw = cutIdx >= 0 ? tail.slice(0, cutIdx) : tail;
            const cleaned = stripBalancedAngles(headerRaw).replace(/\s+/g, " ").trim();
            if (cleaned) {
              const firstToken = cleaned.match(/[A-Za-z_][A-Za-z0-9_]*/)?.[0];
              const colBase = implMatch[1].length + cursor;
              const col = firstToken ? Math.max(1, line.indexOf(firstToken, colBase) + 1) : colBase + 1;
              addSymbol(output, seen, cleaned, "impl", lineNo, col);
            }
          }
        }
      }
    }

    for (let i = 0; i < line.length; i++) {
      if (line[i] === "{") {
        braceDepth++;
        if (pendingMemberBlock) {
          memberBlocks.push(braceDepth);
          pendingMemberBlock = false;
        }
      } else if (line[i] === "}") {
        while (memberBlocks.length && memberBlocks[memberBlocks.length - 1] >= braceDepth) {
          memberBlocks.pop();
        }
        braceDepth = Math.max(0, braceDepth - 1);
      }
    }
    if (pendingMemberBlock && line.includes(";")) pendingMemberBlock = false;
  }
  return output;
}

function extractGo(content) {
  const lines = maskGo(content).split(/\r?\n/);
  const output = [];
  const seen = new Set();
  let braceDepth = 0;
  let parenBlock = null;

  for (let idx = 0; idx < lines.length && output.length < MAX_SYMBOLS_PER_FILE; idx++) {
    const line = lines[idx];
    const lineNo = idx + 1;

    if (braceDepth === 0) {
      if (parenBlock) {
        if (/^\s*\)/.test(line)) {
          parenBlock = null;
        } else if (parenBlock === "type") {
          const typeEntry = /^(\s*)([A-Za-z_][A-Za-z0-9_]*)(?:\s*\[[^\]]*\])?\s*(?:=\s*)?(struct|interface)?\b/.exec(line);
          if (typeEntry && typeEntry[2] !== "_") {
            const kind = typeEntry[3] === "struct" ? "struct" : typeEntry[3] === "interface" ? "interface" : "type";
            addSymbol(output, seen, typeEntry[2], kind, lineNo, typeEntry[1].length + 1);
          }
        } else {
          const valEntry = /^(\s*)([A-Za-z_][A-Za-z0-9_]*)\b/.exec(line);
          if (valEntry && valEntry[2] !== "_") {
            addSymbol(output, seen, valEntry[2], parenBlock === "const" ? "constant" : "variable", lineNo, valEntry[1].length + 1);
          }
        }
      } else {
        const methodMatch = /^(func\s*\([^)]+\)\s*)([A-Za-z_][A-Za-z0-9_]*)\s*(?:\[[^\]]*\]\s*)?\(/.exec(line);
        if (methodMatch) {
          addSymbol(output, seen, methodMatch[2], "method", lineNo, methodMatch[1].length + 1);
        } else {
          const funcMatch = /^(func\s+)([A-Za-z_][A-Za-z0-9_]*)\s*(?:\[[^\]]*\]\s*)?\(/.exec(line);
          if (funcMatch) {
            addSymbol(output, seen, funcMatch[2], "function", lineNo, funcMatch[1].length + 1);
          } else {
            const blockStart = /^(const|var|type)\s*\(\s*$/.exec(line);
            if (blockStart) {
              parenBlock = blockStart[1];
            } else {
              const typeMatch = /^(type\s+)([A-Za-z_][A-Za-z0-9_]*)(?:\s*\[[^\]]*\])?\s*(?:=\s*)?(struct|interface)?\b/.exec(line);
              if (typeMatch && typeMatch[2] !== "_") {
                const kind = typeMatch[3] === "struct" ? "struct" : typeMatch[3] === "interface" ? "interface" : "type";
                addSymbol(output, seen, typeMatch[2], kind, lineNo, typeMatch[1].length + 1);
              } else {
                const constVarMatch = /^((?:const|var)\s+)([A-Za-z_][A-Za-z0-9_]*)\b/.exec(line);
                if (constVarMatch && constVarMatch[2] !== "_") {
                  const kind = constVarMatch[1].startsWith("const") ? "constant" : "variable";
                  addSymbol(output, seen, constVarMatch[2], kind, lineNo, constVarMatch[1].length + 1);
                }
              }
            }
          }
        }
      }
    }

    for (let i = 0; i < line.length; i++) {
      if (line[i] === "{") braceDepth++;
      else if (line[i] === "}") braceDepth = Math.max(0, braceDepth - 1);
    }
  }
  return output;
}

const C_CONTROL_KEYWORDS = new Set([
  "if", "else", "for", "foreach", "while", "switch", "catch", "return", "sizeof", "typeof", "nameof",
  "alignof", "decltype", "static_assert", "using", "lock", "fixed", "synchronized", "assert", "throw",
  "new", "delete", "case", "try", "do", "goto", "super", "this", "base", "operator", "default", "when",
  "typedef", "namespace", "class", "struct", "interface", "enum", "union", "record", "template",
]);

function extractCFamily(content, language) {
  const lines = maskCFamily(content, language).split(/\r?\n/);
  const output = [];
  const seen = new Set();

  // Scope entries: { kind: "namespace" | "type" | "function" | "block", name?: string, depth: number }
  const scopes = [];
  let braceDepth = 0;
  let pendingScope = null;
  let pendingTypedefStruct = false;

  const isInsideFunction = () => scopes.some((s) => s.kind === "function");
  const currentTypeScope = () => {
    for (let i = scopes.length - 1; i >= 0; i--) {
      if (scopes[i].kind === "type") return scopes[i];
      if (scopes[i].kind === "function") return null;
    }
    return null;
  };

  const namespaceRe = /^(\s*(?:export\s+)?namespace\s+)([A-Za-z_][A-Za-z0-9_.:]*)/;
  const typeRe = /^(\s*(?:(?:public|private|protected|internal|static|final|abstract|sealed|partial|readonly|ref|unsafe|export|extern|typedef)\s+)*)(class|struct|interface|enum(?:\s+class|\s+struct)?|record(?:\s+struct|\s+class)?|union)\s+(?:alignas\([^)]*\)\s+)?([A-Za-z_][A-Za-z0-9_]*)\b/;
  const defineRe = /^(\s*#\s*define\s+)([A-Za-z_][A-Za-z0-9_]*)/;

  for (let idx = 0; idx < lines.length && output.length < MAX_SYMBOLS_PER_FILE; idx++) {
    const line = lines[idx];
    const trimmed = line.trim();
    const lineNo = idx + 1;

    if (trimmed) {
      if ((language === "c" || language === "cpp") && trimmed.startsWith("#")) {
        const defMatch = defineRe.exec(line);
        if (defMatch) {
          addSymbol(output, seen, defMatch[2], "constant", lineNo, defMatch[1].length + 1);
        }
        continue;
      }

      if (pendingTypedefStruct && trimmed.startsWith("}")) {
        const aliasMatch = /^\}\s*([A-Za-z_][A-Za-z0-9_]*)\s*;/.exec(trimmed);
        if (aliasMatch) {
          const col = line.indexOf(aliasMatch[1]) + 1;
          addSymbol(output, seen, aliasMatch[1], "type", lineNo, col);
        }
        pendingTypedefStruct = false;
      }

      if (!isInsideFunction()) {
        const nsMatch = namespaceRe.exec(line);
        if (nsMatch) {
          addSymbol(output, seen, nsMatch[2], "namespace", lineNo, nsMatch[1].length + 1);
          pendingScope = { kind: "namespace", name: nsMatch[2] };
        } else {
          const typeMatch = typeRe.exec(line);
          if (typeMatch) {
            const rawKeyword = typeMatch[2].split(/\s+/)[0];
            const kind = rawKeyword === "record" ? "class" : rawKeyword === "union" ? "struct" : rawKeyword;
            const nameOffset = line.indexOf(typeMatch[3], typeMatch[1].length + typeMatch[2].length);
            const isForward = /;\s*$/.test(trimmed) && !trimmed.includes("{");
            if (!isForward || /^typedef\b/.test(trimmed)) {
              addSymbol(output, seen, typeMatch[3], kind, lineNo, nameOffset + 1);
            }
            if (!trimmed.includes(";")) {
              pendingScope = { kind: "type", name: typeMatch[3] };
            }
          } else if (/^\s*typedef\s+(?:struct|enum|union)\s*\{?/.test(line)) {
            pendingTypedefStruct = true;
            pendingScope = { kind: "type", name: "" };
          } else if (
            !/^\s*(?:\[|@|using\b|import\b|package\b|friend\b|return\b|case\b|default\s*:|public\s*:|private\s*:|protected\s*:)/.test(line)
          ) {
            // Check for function / method / constructor declaration or definition.
            const parenIdx = line.indexOf("(");
            if (parenIdx > 0) {
              const beforeParen = line.slice(0, parenIdx);
              if (!beforeParen.includes("=") && !beforeParen.includes(";")) {
                const nameMatch = /([~]?[A-Za-z_][A-Za-z0-9_]*(?:::[~]?[A-Za-z_][A-Za-z0-9_]*)*)\s*(?:<[^>]*>\s*)?$/.exec(beforeParen);
                if (nameMatch) {
                  const fullName = nameMatch[1];
                  const baseName = fullName.includes("::") ? fullName.split("::").pop() : fullName;
                  const cleanBase = baseName.replace(/^~/, "");
                  if (!C_CONTROL_KEYWORDS.has(cleanBase)) {
                    const prefixBeforeName = beforeParen.slice(0, nameMatch.index).trim();
                    const enclosingType = currentTypeScope();
                    const isConstructor = Boolean(enclosingType?.name && cleanBase === enclosingType.name);
                    const hasReturnOrModifier = prefixBeforeName.length > 0 && !/[,?:]$/.test(prefixBeforeName);
                    const isQualifiedCpp = fullName.includes("::");
                    if (isConstructor || hasReturnOrModifier || isQualifiedCpp) {
                      const col = nameMatch.index + 1;
                      const kind = (enclosingType || isQualifiedCpp) ? "method" : "function";
                      addSymbol(output, seen, fullName, kind, lineNo, col);
                      if (!/;\s*$/.test(trimmed) && !/=>/.test(line)) {
                        pendingScope = { kind: "function", name: fullName };
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    }

    for (let i = 0; i < line.length; i++) {
      if (line[i] === "{") {
        braceDepth++;
        if (pendingScope) {
          scopes.push({ ...pendingScope, depth: braceDepth });
          pendingScope = null;
        } else {
          scopes.push({ kind: "block", depth: braceDepth });
        }
      } else if (line[i] === "}") {
        while (scopes.length && scopes[scopes.length - 1].depth >= braceDepth) {
          scopes.pop();
        }
        braceDepth = Math.max(0, braceDepth - 1);
      }
    }
    if (pendingScope && trimmed.endsWith(";")) {
      pendingScope = null;
    }
  }
  return output;
}

function extractCss(content, language) {
  const isScss = language === "scss";
  const lines = maskCss(content, isScss).split(/\r?\n/);
  const output = [];
  const seen = new Set();
  const seenKey = new Set();
  const blockStack = [];

  const addUnique = (name, kind, line, col) => {
    const dedupe = `${kind}\0${name}`;
    if (seenKey.has(dedupe)) return;
    seenKey.add(dedupe);
    addSymbol(output, seen, name, kind, line, col);
  };

  for (let idx = 0; idx < lines.length && output.length < MAX_SYMBOLS_PER_FILE; idx++) {
    const line = lines[idx];
    const lineNo = idx + 1;

    const kfRe = /@(?:-[a-z]+-)?keyframes\s+([A-Za-z_-][A-Za-z0-9_-]*)/g;
    let m;
    while ((m = kfRe.exec(line)) !== null) {
      const col = line.indexOf(m[1], m.index) + 1;
      addUnique(m[1], "keyframes", lineNo, col);
    }

    if (isScss) {
      const scssFnRe = /@(mixin|function)\s+([A-Za-z_-][A-Za-z0-9_-]*)/g;
      while ((m = scssFnRe.exec(line)) !== null) {
        const col = line.indexOf(m[2], m.index) + 1;
        addUnique(m[2], "function", lineNo, col);
      }
      const scssVarRe = /(?:^|[\s{;])(\$[A-Za-z_][A-Za-z0-9_-]*)\s*:/g;
      while ((m = scssVarRe.exec(line)) !== null) {
        const col = line.indexOf(m[1], m.index) + 1;
        addUnique(m[1], "variable", lineNo, col);
      }
    }

    const propRe = /(?:^|[\s{;])(--[A-Za-z0-9_-]+)\s*:/g;
    while ((m = propRe.exec(line)) !== null) {
      const col = line.indexOf(m[1], m.index) + 1;
      addUnique(m[1], "variable", lineNo, col);
    }

    const currentBlock = blockStack[blockStack.length - 1];
    const inKeyframes = blockStack.includes("keyframes");
    const trimmed = line.trim();
    const looksLikeDeclaration = /^[A-Za-z_-][A-Za-z0-9_-]*\s*:(?!:|hover|focus|active|visited|disabled|checked|not\(|is\(|where\(|has\(|first|last|nth|empty|root|enabled|focus-visible|focus-within|placeholder|valid|invalid|required|optional|read-only)/.test(trimmed);
    const canHaveSelectors = !inKeyframes && !trimmed.startsWith("@") && !looksLikeDeclaration &&
      (currentBlock !== "rule" || (isScss && !trimmed.endsWith(";") && (trimmed.includes("{") || trimmed.endsWith(","))));

    if (canHaveSelectors) {
      const headerPart = line.includes("{") ? line.slice(0, line.indexOf("{")) : line;
      const selectorRe = /(^|[\s,+~>(])([.#][A-Za-z_-][A-Za-z0-9_-]*)/g;
      while ((m = selectorRe.exec(headerPart)) !== null) {
        const sel = m[2];
        const col = m.index + m[1].length + 1;
        addUnique(sel, sel.startsWith(".") ? "class" : "selector", lineNo, col);
      }
    }

    // Track block types for nested @media/@supports/@keyframes vs rules.
    for (let i = 0; i < line.length; i++) {
      if (line[i] === "{") {
        const before = line.slice(0, i).trim();
        if (/^@(?:-[a-z]+-)?keyframes\b/.test(before)) blockStack.push("keyframes");
        else if (/^@(?:media|supports|layer|container|scope|document)\b/.test(before)) blockStack.push("at-group");
        else blockStack.push("rule");
      } else if (line[i] === "}") {
        blockStack.pop();
      }
    }
  }
  return output;
}

function extractMarkdown(content) {
  const lines = content.split(/\r?\n/);
  const output = [];
  const seen = new Set();
  let i = 0;

  // Skip YAML frontmatter if present at top of file.
  if (lines[0]?.trim() === "---") {
    i = 1;
    while (i < lines.length && lines[i].trim() !== "---" && lines[i].trim() !== "...") i++;
    i++;
  }

  let fenceChar = "";
  let fenceLen = 0;

  for (; i < lines.length && output.length < MAX_SYMBOLS_PER_FILE; i++) {
    const line = lines[i];
    const fenceMatch = /^[ ]{0,3}(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!fenceChar) {
        fenceChar = marker[0];
        fenceLen = marker.length;
        continue;
      }
      if (marker[0] === fenceChar && marker.length >= fenceLen && !line.slice(fenceMatch[0].length).trim()) {
        fenceChar = "";
        fenceLen = 0;
        continue;
      }
    }
    if (fenceChar) continue;

    const headingMatch = /^([ ]{0,3}#{1,4}[ \t]+)(.+?)(?:[ \t]+#+[ \t]*)?$/.exec(line);
    if (headingMatch) {
      const title = headingMatch[2].trim();
      if (title) {
        addSymbol(output, seen, title, "heading", i + 1, headingMatch[1].length + 1);
      }
    }
  }
  return output;
}

function extractPolyglotSymbols(filename, content, explicitLanguage) {
  if (typeof content !== "string" || !content) return [];
  const language = explicitLanguage ?? polyglotLanguageFor(filename);
  if (!language) return [];
  let symbols;
  switch (language) {
    case "python":
      symbols = extractPython(content);
      break;
    case "rust":
      symbols = extractRust(content);
      break;
    case "go":
      symbols = extractGo(content);
      break;
    case "c":
    case "cpp":
    case "csharp":
    case "java":
      symbols = extractCFamily(content, language);
      break;
    case "css":
    case "scss":
      symbols = extractCss(content, language);
      break;
    case "markdown":
      symbols = extractMarkdown(content);
      break;
    default:
      return [];
  }
  return symbols.sort((left, right) => left.line - right.line || left.column - right.column);
}

module.exports = {
  MAX_SYMBOLS_PER_FILE,
  SUPPORTED_POLYGLOT_LANGUAGES,
  polyglotLanguageFor,
  extractPolyglotSymbols,
};
