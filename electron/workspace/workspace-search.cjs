"use strict";

// Workspace-bounded text search for the workbench grep tool.
//
// The visible output keeps Pi's grep format (`path:line: text`, context lines as
// `path-line- text`) so models see the same contract. `details.matches` adds the
// exact location of every hit: workspace-relative path, 1-based line and the
// 1-based UTF-16 column range of each submatch, end exclusive.

const { spawn } = require("node:child_process");
const fs = require("node:fs/promises");
const path = require("node:path");
const { createInterface } = require("node:readline");
const { inspectWorkspacePath, isInside, pathKey, realDirectory } = require("./workspace-paths.cjs");

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 1000;
const MAX_CONTEXT = 20;
const MAX_PATTERN = 4096;
const MAX_LINE_CHARS = 500;
const MAX_OUTPUT_BYTES = 50 * 1024;
const MAX_FILE_SIZE = "8M";

function abortError() {
  return new Error("Operation aborted");
}

function searchInput(input) {
  const source = input && typeof input === "object" ? input : {};
  const { pattern, glob, ignoreCase, literal } = source;
  if (typeof pattern !== "string" || !pattern || pattern.length > MAX_PATTERN || pattern.includes("\0")) {
    throw new Error("检索模式无效 · Invalid search pattern");
  }
  if (glob !== undefined && (typeof glob !== "string" || !glob || glob.length > 512 || glob.includes("\0"))) {
    throw new Error("文件筛选模式无效 · Invalid file glob");
  }
  const number = (value, fallback, max) => {
    if (value === undefined || value === null) return fallback;
    if (typeof value !== "number" || !Number.isFinite(value)) throw new Error("检索数量参数无效 · Invalid numeric search option");
    return Math.max(0, Math.min(max, Math.trunc(value)));
  };
  return {
    pattern, glob, ignoreCase: ignoreCase === true, literal: literal === true,
    context: number(source.context, 0, MAX_CONTEXT), limit: Math.max(1, number(source.limit, DEFAULT_LIMIT, MAX_LIMIT)),
  };
}

function decodeLine(lines) {
  if (typeof lines?.text === "string") return { text: lines.text, bytes: Buffer.from(lines.text, "utf8") };
  if (typeof lines?.bytes === "string") {
    const bytes = Buffer.from(lines.bytes, "base64");
    return { text: bytes.toString("utf8"), bytes };
  }
  return { text: "", bytes: Buffer.alloc(0) };
}

function displayLine(text) {
  const clean = text.replace(/\r?\n$/, "").replace(/\r/g, "");
  if (clean.length <= MAX_LINE_CHARS) return { text: clean, truncated: false };
  return { text: `${clean.slice(0, MAX_LINE_CHARS)}... [truncated]`, truncated: true };
}

// rg reports byte offsets into the raw line. Columns are what editors show.
function column(bytes, offset) {
  return bytes.subarray(0, Math.max(0, Math.min(bytes.length, offset))).toString("utf8").length + 1;
}

function posix(value) {
  return value.split(path.sep).join("/");
}

// Windows file names are case-insensitive, so are the globs that select them.
const GLOB = process.platform === "win32" ? "--iglob" : "--glob";

function searchEnvironment() {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^RIPGREP_CONFIG_PATH$/i.test(key)));
}

// Regular files below `directory` in path order, as ripgrep enumerates them:
// .gitignore and other ignore files apply, hidden files are included, links
// are not followed and Git metadata and node_modules are skipped. `accept`
// receives each path relative to `directory` and returns true to keep it;
// enumeration stops once `limit` paths are kept.
async function listWorkspaceFiles({ directory, rg, accept, limit, signal }) {
  if (typeof rg !== "string" || !path.isAbsolute(rg)) throw new Error("ripgrep unavailable");
  const args = ["--no-config", "--files", "--hidden", "--no-follow", "--no-messages", "--sort", "path",
    GLOB, "!.git", GLOB, "!node_modules", "--", directory];
  const child = spawn(rg, args, { cwd: directory, env: searchEnvironment(), windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  const kept = [];
  let stopped = false;
  let stderr = "";
  let chain = Promise.resolve();
  const stop = () => { if (!stopped) { stopped = true; child.kill(); } };
  signal?.addEventListener("abort", stop, { once: true });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => { if (stderr.length < 16_384) stderr += chunk; });
  const reader = createInterface({ input: child.stdout, crlfDelay: Infinity });
  reader.on("line", (line) => {
    if (!line || stopped) return;
    chain = chain.then(async () => {
      if (stopped) return;
      const relative = posix(path.relative(directory, path.resolve(directory, line)));
      if (!relative || relative.startsWith("../") || path.isAbsolute(relative)) return;
      if (!await accept(relative) || stopped) return;
      kept.push(relative);
      if (kept.length >= limit) stop();
    });
  });
  const exit = await new Promise((resolve) => {
    let failure;
    child.once("error", (error) => { failure = error; });
    child.once("close", (code) => resolve({ code, failure }));
  });
  reader.close();
  signal?.removeEventListener("abort", stop);
  await chain;
  if (signal?.aborted) throw abortError();
  if (exit.failure) throw new Error(`Failed to run ripgrep: ${exit.failure.message}`);
  if (!stopped && exit.code !== 0 && exit.code !== 1 && !(exit.code === 2 && kept.length)) {
    throw new Error(stderr.trim() || `ripgrep exited with code ${exit.code}`);
  }
  return kept;
}

async function grepWorkspace({ cwd, target, rg, input, signal }) {
  const options = searchInput(input);
  if (typeof rg !== "string" || !path.isAbsolute(rg)) throw new Error("ripgrep unavailable");
  const root = await realDirectory(cwd);
  const requested = path.resolve(root, typeof target === "string" && target ? target : ".");
  if (pathKey(requested) !== pathKey(root) && !isInside(root, requested)) throw new Error("检索路径超出当前工作区 · Search path is outside the workspace");
  const relativeTarget = posix(path.relative(root, requested));
  let searchPath = root;
  let directory = true;
  if (relativeTarget) {
    const checked = await inspectWorkspacePath(root, relativeTarget, "any");
    if (!checked.info) throw new Error(`Path not found: ${relativeTarget}`);
    if (checked.info.isFile() && checked.info.nlink > 1) throw new Error("检索不能访问多重硬链接文件 · Search cannot read a multiply linked file");
    searchPath = checked.absolute;
    directory = checked.info.isDirectory();
  }
  signal?.throwIfAborted();

  // --sort path keeps results and the match limit independent of thread timing.
  const args = ["--no-config", "--json", "--line-number", "--color=never", "--hidden", "--no-follow", "--no-messages", "--sort", "path",
    "--max-filesize", MAX_FILE_SIZE, GLOB, "!.git"];
  if (options.ignoreCase) args.push("--ignore-case");
  else args.push("--case-sensitive");
  if (options.literal) args.push("--fixed-strings");
  if (options.glob) args.push(GLOB, options.glob);
  if (options.context) args.push("--context", String(options.context));
  args.push("--", options.pattern, searchPath);
  const child = spawn(rg, args, { cwd: root, env: searchEnvironment(), windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });

  const authorized = new Map();
  const files = new Map();
  const order = [];
  const matches = [];
  let excluded = 0;
  let matchCount = 0;
  let matchLimitReached = false;
  // After the limit, only the trailing context of the last counted match is kept.
  let trailing;
  let stopped = false;
  let stderr = "";
  let chain = Promise.resolve();

  const stop = () => { if (!stopped) { stopped = true; child.kill(); } };
  const onAbort = () => stop();
  signal?.addEventListener("abort", onAbort, { once: true });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => { if (stderr.length < 16_384) stderr += chunk; });

  // Every reported file is re-checked against the workspace boundary. rg does
  // not follow links, and shared hard links are excluded like the read tool does.
  async function allowed(reported) {
    const absolute = path.resolve(root, reported);
    const key = pathKey(absolute);
    if (!authorized.has(key)) {
      authorized.set(key, (async () => {
        if (!isInside(root, absolute)) return undefined;
        const relative = posix(path.relative(root, absolute));
        try {
          const checked = await inspectWorkspacePath(root, relative, "file");
          return checked.info?.isFile() && checked.info.nlink === 1 ? relative : undefined;
        } catch {
          return undefined;
        }
      })().then((relative) => { if (!relative) excluded++; return relative; }));
    }
    return authorized.get(key);
  }

  // Events are consumed in rg's path order, one at a time, so a file excluded
  // at the boundary never counts toward the limit and the kept window is the
  // same on every run.
  async function consume(event) {
    if (stopped) return;
    const reported = event.data?.path?.text;
    if (typeof reported !== "string") return;
    if (trailing && (event.type !== "context" || reported !== trailing.reported || event.data?.line_number > trailing.through)) {
      stop();
      return;
    }
    if (event.type === "end") return;
    const lineNumber = event.data?.line_number;
    if (!Number.isSafeInteger(lineNumber)) return;
    const relative = await allowed(reported);
    if (!relative || stopped) return;
    if (event.type === "match") {
      matchCount++;
      if (matchCount >= options.limit) {
        matchLimitReached = true;
        if (options.context) trailing = { reported, through: lineNumber + options.context };
        else stop();
      }
    }
    const { text, bytes } = decodeLine(event.data.lines);
    const ranges = event.type === "match" && Array.isArray(event.data.submatches)
      ? event.data.submatches.filter((item) => Number.isSafeInteger(item?.start) && Number.isSafeInteger(item?.end))
        .map((item) => [column(bytes, item.start), column(bytes, item.end)]) : [];
    if (!files.has(relative)) {
      files.set(relative, []);
      order.push(relative);
    }
    files.get(relative).push({ kind: event.type, line: lineNumber, text, ranges });
  }

  const reader = createInterface({ input: child.stdout, crlfDelay: Infinity });
  reader.on("line", (line) => {
    if (!line || stopped) return;
    let event;
    try { event = JSON.parse(line); } catch { return; }
    if (event.type !== "match" && event.type !== "context" && event.type !== "end") return;
    chain = chain.then(() => consume(event));
  });

  const exit = await new Promise((resolve) => {
    let failure;
    child.once("error", (error) => { failure = error; });
    child.once("close", (code) => resolve({ code, failure }));
  });
  reader.close();
  signal?.removeEventListener("abort", onAbort);
  await chain;
  if (signal?.aborted) throw abortError();
  if (exit.failure) throw new Error(`Failed to run ripgrep: ${exit.failure.message}`);
  const partial = exit.code === 2;
  if (!matchLimitReached && exit.code !== 0 && exit.code !== 1 && !(partial && order.length)) {
    throw new Error(stderr.trim() || `ripgrep exited with code ${exit.code}`);
  }

  const display = (relative) => {
    if (!directory) return path.posix.basename(relative);
    const base = relativeTarget ? path.posix.relative(relativeTarget, relative) : relative;
    return base && !base.startsWith("..") ? base : relative;
  };
  const output = [];
  let linesTruncated = false;
  order.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const relative of order) {
    const shown = display(relative);
    for (const row of files.get(relative).sort((a, b) => a.line - b.line)) {
      const { text, truncated } = displayLine(row.text);
      linesTruncated ||= truncated;
      output.push(row.kind === "match" ? `${shown}:${row.line}: ${text}` : `${shown}-${row.line}- ${text}`);
      if (row.kind === "match") {
        matches.push({ path: relative, line: row.line, column: row.ranges[0]?.[0] ?? 1, ranges: row.ranges });
      }
    }
  }
  const details = { matches, matchCount: matches.length, fileCount: order.length, excludedFiles: excluded, engine: "ripgrep" };
  if (!matches.length) {
    const notice = excluded ? `\n\n[Skipped ${excluded} linked or shared file(s) at the workspace boundary]` : "";
    return { content: [{ type: "text", text: `No matches found${notice}` }], details };
  }
  let text = output.join("\n");
  const notices = [];
  if (matchLimitReached) {
    notices.push(`${options.limit} matches limit reached. Use limit=${Math.min(MAX_LIMIT, options.limit * 2)} for more, or refine pattern`);
    details.matchLimitReached = options.limit;
  }
  if (Buffer.byteLength(text, "utf8") > MAX_OUTPUT_BYTES) {
    const kept = [];
    let size = 0;
    for (const row of output) {
      const next = Buffer.byteLength(row, "utf8") + 1;
      if (size + next > MAX_OUTPUT_BYTES) break;
      kept.push(row);
      size += next;
    }
    text = kept.join("\n");
    details.truncation = { truncated: true, truncatedBy: "bytes", outputLines: kept.length, totalLines: output.length, maxBytes: MAX_OUTPUT_BYTES };
    notices.push("50.0KB limit reached");
  }
  if (linesTruncated) {
    notices.push(`Some lines truncated to ${MAX_LINE_CHARS} chars. Use read tool to see full lines`);
    details.linesTruncated = true;
  }
  if (excluded) notices.push(`Skipped ${excluded} linked or shared file(s) at the workspace boundary`);
  if (partial) notices.push("Some files could not be read");
  if (notices.length) text += `\n\n[${notices.join(". ")}]`;
  return { content: [{ type: "text", text }], details };
}

module.exports = { grepWorkspace, listWorkspaceFiles, searchInput, DEFAULT_LIMIT, MAX_LIMIT };
