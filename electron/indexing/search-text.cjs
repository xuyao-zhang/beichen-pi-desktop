"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { isPathInside, pathsEqual } = require("../runtime-utils.cjs");
const { inspectPath, indexPath } = require("./inventory.cjs");

const run = promisify(execFile);
const NO_CONFIG = { ...process.env };
for (const key of Object.keys(NO_CONFIG)) if (/^RIPGREP_CONFIG_PATH$/i.test(key)) delete NO_CONFIG[key];
const PRIVATE_COMPONENTS = [".git", ".svn", ".hg", ".codex", ".claude", ".gemini", ".pi", ".beichen", ".env", ".env.*", "node_modules",
  "auth.json", "credentials.json"];
const MAX_MATCHES = 100;
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;

async function verifyRipgrep(candidate, projectRoot) {
  if (typeof candidate !== "string" || !path.isAbsolute(candidate) || isPathInside(projectRoot, candidate)) return undefined;
  try {
    const resolved = await fs.realpath(candidate);
    if (isPathInside(projectRoot, resolved)) return undefined;
    const stat = await fs.lstat(resolved);
    if (!stat.isFile()) return undefined;
    const { stdout } = await run(resolved, ["--version"], { windowsHide: true, maxBuffer: 48_000, timeout: 3000, cwd: path.dirname(resolved) });
    return /^ripgrep [0-9]+\.[0-9]+\.[0-9]+/m.test(stdout) ? resolved : undefined;
  } catch {
    return undefined;
  }
}

function textInput(input) {
  const query = input?.query;
  const limit = input?.limit ?? 50;
  if (typeof query !== "string" || !query.trim() || query.length > 500 || /[\x00\r\n]/.test(query) ||
      !Number.isInteger(limit) || limit < 1 || limit > MAX_MATCHES) throw new Error("index_text_query_invalid");
  const scope = input.path === undefined || input.path === "." ? undefined : indexPath(input.path);
  if (input.path !== undefined && input.path !== "." && !scope) throw new Error("index_path_invalid");
  return { query, limit, scope, ignoreCase: input.ignoreCase === true };
}

async function searchText(root, rg, input, allowsFile, signal) {
  const { query, limit, scope, ignoreCase } = textInput(input);
  if (!rg || pathsEqual(root, rg) || isPathInside(root, rg)) throw new Error("index_ripgrep_unavailable");
  const selected = scope ? await inspectPath(root, scope, true) : undefined;
  if (scope && (!selected || (!selected.stat.isDirectory() && !allowsFile(scope)))) throw new Error("index_path_invalid");
  const args = ["--no-config", "--json", "--line-number", "--fixed-strings", "--hidden", "--no-follow",
    "--max-filesize", "2M", "--max-count", String(limit + 1), ...(ignoreCase ? ["--ignore-case"] : ["--case-sensitive"])];
  for (const pattern of PRIVATE_COMPONENTS) args.push("--iglob", "!**/" + pattern, "--iglob", "!**/" + pattern + "/**");
  args.push("--", query, selected?.absolute ?? root);
  let raw;
  try {
    raw = (await run(rg, args, { cwd: root, env: NO_CONFIG, signal, timeout: 6000, windowsHide: true, maxBuffer: MAX_OUTPUT_BYTES })).stdout;
  } catch (error) {
    if (signal?.aborted) throw signal.reason;
    if (error?.code === 1) return { matches: [], truncated: false };
    // Exit 2 means some file could not be read (locked, no access) while the rest were searched: keep what was found.
    if (error?.code === 2 && typeof error.stdout === "string" && error.stdout) raw = error.stdout;
    else if (error?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") throw new Error("index_text_result_limit");
    else throw new Error("index_text_search_failed");
  }
  const matches = [];
  const authorized = new Map();
  let truncated = false;
  for (const record of raw.split("\n")) {
    if (!record) continue;
    let event;
    try { event = JSON.parse(record); } catch { continue; }
    if (event.type !== "match" || typeof event.data?.path?.text !== "string" || typeof event.data?.lines?.text !== "string") continue;
    const data = event.data;
    const relative = indexPath(path.relative(root, path.resolve(root, data.path.text)));
    if (!relative || !allowsFile(relative)) continue;
    if (!authorized.has(relative)) authorized.set(relative, Boolean(await inspectPath(root, relative)));
    if (!authorized.get(relative)) continue;
    const line = data.lines.text.replace(/\r?\n$/, "");
    const encoded = Buffer.from(line);
    for (const submatch of data.submatches) {
      if (matches.length >= limit) {
        truncated = true;
        break;
      }
      matches.push({ path: relative, line: data.line_number, column: encoded.subarray(0, submatch.start).toString("utf8").length + 1,
        length: encoded.subarray(submatch.start, submatch.end).toString("utf8").length, preview: line.slice(0, 280) });
    }
    if (truncated) break;
  }
  return { matches, truncated };
}

module.exports = { verifyRipgrep, searchText };
