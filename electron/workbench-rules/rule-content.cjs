"use strict";

const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { compareText, hash, isBelow, readRule, safeImport } = require("./rule-files.cjs");

const MAX_INCLUDES = 24;
const MAX_INCLUDE_DEPTH = 5;
const MAX_EXPANDED_BYTES = 48 * 1024;
const MAX_PATH_PATTERNS = 32;
const MAX_CONFLICTS = 48;
let piFrontmatter;

async function conditionalRule(text) {
  if (!/^---[ \t]*(?:\r?\n|$)/.test(text)) return { text };
  const normalized = text.replaceAll("\r\n", "\n");
  const opener = /^---[ \t]*\n/.exec(normalized);
  if (!opener) throw new Error("Malformed rule frontmatter");
  const rest = normalized.slice(opener[0].length);
  const closer = /^---[ \t]*(?:\n|$)/m.exec(rest);
  if (!closer || closer.index > 8_192) throw new Error("Malformed rule frontmatter");
  const yaml = rest.slice(0, closer.index).replace(/\n$/, "");
  if (/^---[^ \t\n]/m.test(yaml)) throw new Error("Malformed rule frontmatter");
  const bundle = path.join(__dirname, "../../node_modules/@earendil-works/pi-coding-agent/dist/bundle/index.js");
  const unpacked = bundle.replace(`${path.sep}app.asar${path.sep}`, `${path.sep}app.asar.unpacked${path.sep}`);
  const bundledPi = pathToFileURL(unpacked);
  piFrontmatter ??= import(bundledPi.href).then((module) => module.parseFrontmatter);
  const parse = await piFrontmatter;
  const { frontmatter } = parse(`---\n${yaml}\n---\n`);
  if (!frontmatter || typeof frontmatter !== "object" || Array.isArray(frontmatter)) throw new Error("Invalid rule frontmatter");
  const body = rest.slice(closer.index + closer[0].length);
  if (!Object.hasOwn(frontmatter, "paths")) return { text: body };
  const paths = Array.isArray(frontmatter.paths) ? frontmatter.paths : [frontmatter.paths];
  if (!paths.length || paths.length > MAX_PATH_PATTERNS) throw new Error("Invalid rule path pattern count");
  const patterns = paths.map((value) => {
    if (typeof value !== "string" || !value.length || value.length > 256 || /[\\:\u0000-\u001f]/.test(value)) {
      throw new Error("Invalid rule path pattern");
    }
    const glob = value.replace(/^\/+/, "").replace(/^\.\//, "");
    if (!glob || glob.split("/").some((part) => !part || part === ".." || part === ".")) throw new Error("Invalid rule path boundary");
    return { pattern: value, glob: !value.startsWith("/") && !glob.includes("/") ? `**/${glob}` : glob };
  });
  return { text: body, patterns };
}

function matchingTargets(source, patterns) {
  if (!patterns) return source.targets;
  return source.targets.filter((target) => {
    if (!isBelow(source.directory, target)) return false;
    const relative = source.directory ? target.slice(source.directory.length + 1) : target;
    return relative && patterns.some(({ glob }) => path.posix.matchesGlob(relative, glob));
  });
}

function linesOf(text) {
  const lines = [];
  let fence;
  for (const line of text.split(/\r?\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = undefined;
      lines.push({ line, prose: false });
    } else if (marker) {
      fence = marker[1];
      lines.push({ line, prose: false });
    } else {
      lines.push({ line, prose: !/^(?: {4}|\t)/.test(line) });
    }
  }
  return lines;
}

async function expandRule({ root, source, text, budget, issues }) {
  const includes = [];
  const active = new Set();
  let remaining = MAX_EXPANDED_BYTES;
  let attempted = 0;

  function record(file, state, image = {}) {
    includes.push({ file, state, ...(image.sha256 ? { sha256: image.sha256, bytes: image.bytes } : {}) });
  }

  function append(output, line) {
    const bytes = Buffer.byteLength(line, "utf8") + 1;
    if (bytes > remaining) throw new Error("include-byte-limit");
    remaining -= bytes;
    output.push(line);
  }

  async function visit(file, value, depth) {
    const fileKey = process.platform === "win32" ? file.toLowerCase() : file;
    active.add(fileKey);
    const output = [];
    try {
      for (const { line, prose } of linesOf(value)) {
        const reference = prose && /^ {0,3}@(\S+\.(?:md|markdown))[ \t]*$/i.exec(line);
        if (!reference) { append(output, line); continue; }
        if (++attempted > MAX_INCLUDES) throw new Error("include-limit");
        const target = safeImport(file, reference[1]);
        if (!target) { record(file, "unsafe-include"); continue; }
        if (depth >= MAX_INCLUDE_DEPTH) { record(target, "include-depth"); continue; }
        const targetKey = process.platform === "win32" ? target.toLowerCase() : target;
        if (active.has(targetKey)) { record(target, "include-cycle"); continue; }
        const image = await readRule(root, target, budget);
        if (image.state !== "available") { record(target, image.reason ?? image.state, image); continue; }
        record(target, "included", image);
        append(output, `[Included ${JSON.stringify(target)}]`);
        output.push(await visit(target, image.text, depth + 1));
        append(output, "[End of included rules]");
      }
      return output.join("\n");
    } finally { active.delete(fileKey); }
  }

  try {
    const body = await visit(source.file, text, 0);
    for (const include of includes.filter(({ state }) => state !== "included")) issues.push({ file: include.file, reason: include.state });
    return { body, includes };
  } catch (error) {
    return { includes, reason: ["include-limit", "include-byte-limit"].includes(error.message) ? error.message : "unsafe-include" };
  }
}

async function projectBody(scope, source, image, budget, issues) {
  let parsed;
  try { parsed = source.pathRule ? await conditionalRule(image.text) : { text: image.text }; }
  catch { return { reason: "invalid-frontmatter" }; }
  const rulePaths = parsed.patterns?.map(({ pattern }) => pattern);
  const targets = matchingTargets(source, parsed.patterns);
  if (parsed.patterns && !targets.length) return { targets, rulePaths, state: "out-of-scope" };
  if (!parsed.text.trim()) return { targets, rulePaths, state: "empty" };
  if (source.standard !== "gemini" && source.standard !== "claude") return { targets, rulePaths, body: parsed.text };
  return { targets, rulePaths, ...await expandRule({ root: scope.root, source, text: parsed.text, budget, issues }) };
}

function sections(text) {
  const result = new Map();
  let heading;
  let body = [];
  function remember() {
    const normalized = body.join("\n").trim();
    if (heading && normalized && !result.has(heading)) result.set(heading, hash(normalized));
  }
  for (const { line, prose } of linesOf(text)) {
    const match = prose && /^ {0,3}#{1,6}\s+(.{1,140}?)(?:\s+#+)?\s*$/.exec(line);
    if (match) {
      remember();
      heading = match[1].trim().normalize("NFKC").toLowerCase().replace(/\s+/g, " ");
      body = [];
    } else if (heading) body.push(line);
  }
  remember();
  return result;
}

function overlappingSources(left, right) {
  if (left.origin === "global" || right.origin === "global") return true;
  if (left.scope.rulePaths || right.scope.rulePaths) {
    if (left.scope.rulePaths && right.scope.rulePaths) return left.scope.targets.some((target) => right.scope.targets.includes(target));
    const [conditional, other] = left.scope.rulePaths ? [left, right] : [right, left];
    return conditional.scope.targets.some((target) => isBelow(other.scope.directory, target));
  }
  return isBelow(left.scope.directory, right.scope.directory) || isBelow(right.scope.directory, left.scope.directory);
}

function ruleConflicts(inOrder, overrides, issues) {
  const headings = new Map();
  for (const source of inOrder) {
    for (const [heading, bodySha] of sections(source.body)) {
      const slots = headings.get(heading) ?? [];
      slots.push({ source, bodySha });
      headings.set(heading, slots);
    }
  }
  const conflicts = [...overrides];
  for (const [heading, sources] of [...headings].sort(([a], [b]) => compareText(a, b))) {
    const matches = sources.filter((left) => sources.some((right) => left.bodySha !== right.bodySha && overlappingSources(left.source, right.source)));
    if (matches.length < 2) continue;
    if (conflicts.length >= MAX_CONFLICTS) { issues.push({ reason: "conflict-limit" }); break; }
    const sourceIds = matches.map(({ source }) => source.id);
    conflicts.push({ kind: "different-section", heading, sourceIds, higherPriority: sourceIds.at(-1) });
  }
  return conflicts;
}

function ruleBlock(source) {
  const scope = source.origin === "global" ? "global" : source.scope.directory || ".";
  const header = `### ${source.standard} ${JSON.stringify(source.file ?? source.label)} (scope ${JSON.stringify(scope)})`;
  const targets = source.scope.targets.length && (source.scope.rulePaths || !source.scope.selected) ?
    `\nApplies to ${source.scope.targets.map((target) => JSON.stringify(target)).join(", ")}.` : "";
  return `${header}${targets}\n\n${source.body}\n`;
}

module.exports = { projectBody, ruleBlock, ruleConflicts };
