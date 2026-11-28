"use strict";

// Glob matching for the workbench find tool.
//
// node:path's matchesGlob never lets * or ** match a name that starts with a
// dot, so "**/*.ts" misses ".github/check.ts" while Pi's fd-based find (run with
// --hidden) and the workbench grep both include hidden files. This matcher keeps
// the same syntax (*, ?, **, [...], [!...], {a,b}) with dot files included, and
// folds case where the file system does (Windows).

const SPECIAL = /[\\^$.+()|{}[\]]/;

function escapeCharacter(character) {
  return SPECIAL.test(character) || character === "/" ? `\\${character}` : character;
}

function classBody(pattern, start) {
  // Returns [regex source, index after "]"] or undefined for a literal "[".
  let index = start + 1;
  let body = "";
  if (pattern[index] === "!" || pattern[index] === "^") {
    body += "^";
    index++;
  }
  let first = true;
  for (; index < pattern.length; index++) {
    const character = pattern[index];
    if (character === "]" && !first) return [`(?!/)[${body}]`, index + 1];
    first = false;
    if (character === "/") return undefined;
    body += character === "\\" || character === "[" || character === "^" ? `\\${character}` : character;
  }
  return undefined;
}

function compileGlob(pattern, { foldCase = process.platform === "win32" } = {}) {
  if (typeof pattern !== "string" || !pattern || pattern.includes("\0")) throw new Error("Invalid glob pattern");
  let source = "";
  let depth = 0;
  for (let index = 0; index < pattern.length;) {
    const character = pattern[index];
    if (character === "*") {
      const doubled = pattern[index + 1] === "*";
      const segmentStart = index === 0 || pattern[index - 1] === "/";
      const end = index + (doubled ? 2 : 1);
      const segmentEnd = end === pattern.length || pattern[end] === "/";
      if (doubled && segmentStart && segmentEnd) {
        if (end === pattern.length) {
          source += index === 0 ? ".*" : "";
          if (index > 0) source = `${source.slice(0, -2)}(?:/.*)?`;
          index = end;
        } else {
          source += "(?:[^/]*/)*";
          index = end + 1;
        }
        continue;
      }
      source += "[^/]*";
      index = end;
      continue;
    }
    if (character === "?") { source += "[^/]"; index++; continue; }
    if (character === "[") {
      const parsed = classBody(pattern, index);
      if (parsed) { source += parsed[0]; index = parsed[1]; continue; }
      source += "\\["; index++; continue;
    }
    if (character === "{") { depth++; source += "(?:"; index++; continue; }
    if (character === "}" && depth) { depth--; source += ")"; index++; continue; }
    if (character === "," && depth) { source += "|"; index++; continue; }
    if (character === "\\" && index + 1 < pattern.length) { source += escapeCharacter(pattern[index + 1]); index += 2; continue; }
    source += escapeCharacter(character);
    index++;
  }
  if (depth) throw new Error("Unbalanced braces in glob pattern");
  return new RegExp(`^${source}$`, foldCase ? "iu" : "u");
}

module.exports = { compileGlob };
