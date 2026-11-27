import { constants } from "node:fs";
import { lstat, open, opendir, realpath } from "node:fs/promises";
import path from "node:path";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const TOOLS = new Set(["read", "find", "grep", "ls", "beichen_recall_tool_result"]);
const PROTECTED = /^(?:\.(?:git|svn|hg|codex|claude|gemini|pi|beichen|env(?:\..*)?)|node_modules|auth\.json|credentials\.json)$/i;
const MAX_FILE = 16 * 1024 * 1024;
const MAX_SEARCH_FILE = 2 * 1024 * 1024;
const MAX_SEARCH_BYTES = 24 * 1024 * 1024;
const MAX_SCAN = 12_000;
const MAX_RESULTS = 200;
const MAX_LINE = 2_000;
const MAX_OUTPUT = 48_000;
const decoder = new TextDecoder("utf-8", { fatal: true });

function validRelative(root: string, candidate: string) {
  const relative = path.relative(root, candidate);
  return relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative) &&
    !relative.split(path.sep).some((segment) => PROTECTED.test(segment) || /[\x00-\x1f:]/.test(segment));
}

async function checkedPath(root: string, input: string) {
  if (!input || input.length > 4_096 || /[\x00-\x1f]/.test(input) || /^[~@]/.test(input) ||
      input.split(/[\\/]/).includes("..") || /^\\\\[?.]\\/.test(input)) {
    throw new Error("Choose a path inside this project.");
  }
  const filename = path.resolve(root, input);
  if (!validRelative(root, filename)) throw new Error("Choose a path inside this project.");
  const actual = await realpath(filename);
  const stat = await lstat(filename, { bigint: true });
  if (stat.isSymbolicLink() || path.relative(filename, actual) !== "" ||
      !(stat.isDirectory() || (stat.isFile() && stat.nlink === 1n))) {
    throw new Error("This path cannot be read from the side chat.");
  }
  return { filename, stat };
}

function matchesFile(left: Awaited<ReturnType<typeof checkedPath>>["stat"], right: typeof left) {
  return right.isFile() && left.dev === right.dev && left.ino === right.ino &&
    left.mtimeNs === right.mtimeNs && left.ctimeNs === right.ctimeNs && left.size === right.size;
}

async function readFile(root: string, filename: string, maximum: number, signal?: AbortSignal) {
  const expected = await checkedPath(root, filename);
  if (!expected.stat.isFile() || expected.stat.size > BigInt(maximum)) throw new Error("This file exceeds the side chat read limit.");
  const handle = await open(expected.filename, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    if (!matchesFile(expected.stat, await handle.stat({ bigint: true }))) throw new Error("The file changed before it could be read.");
    const buffer = Buffer.alloc(Number(expected.stat.size) + 1);
    let used = 0;
    while (used < buffer.length) {
      signal?.throwIfAborted();
      const { bytesRead } = await handle.read(buffer, used, buffer.length - used, used);
      if (!bytesRead) break;
      used += bytesRead;
    }
    if (BigInt(used) !== expected.stat.size || !matchesFile(expected.stat, (await checkedPath(root, filename)).stat)) {
      throw new Error("The file changed while it was being read.");
    }
    return buffer.subarray(0, used);
  } finally {
    await handle.close();
  }
}

function imageType(bytes: Buffer) {
  if (bytes.length > 5 * 1024 * 1024) return;
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "image/png";
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "image/jpeg";
  if (/^GIF8[79]a$/.test(bytes.subarray(0, 6).toString("ascii"))) return "image/gif";
  if (bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
}

function boundedText(lines: string[], truncated = false) {
  const value = lines.join("\n");
  return { content: [{ type: "text" as const, text: value.slice(0, MAX_OUTPUT) +
    (truncated || value.length > MAX_OUTPUT ? "\n[Result limit reached]" : "") }], details: undefined };
}

function checkGlob(pattern: string) {
  if (!pattern || pattern.length > 200 || (pattern.match(/[*?[{]/g)?.length ?? 0) > 14 ||
      pattern.split(/[\\/]/).includes("..") || /[\x00-\x1f\\:]/.test(pattern) || pattern.startsWith("/")) {
    throw new Error("Use a bounded project file glob.");
  }
  return pattern;
}

async function* visit(root: string, start: string, recursive: boolean, signal?: AbortSignal) {
  const directories = [start];
  let seen = 0;
  while (directories.length) {
    signal?.throwIfAborted();
    const dir = directories.pop()!;
    const { filename } = await checkedPath(root, dir);
    const stream = await opendir(filename);
    for await (const entry of stream) {
      signal?.throwIfAborted();
      if (++seen > MAX_SCAN) return true;
      if (entry.isSymbolicLink() || PROTECTED.test(entry.name) || (!entry.isFile() && !entry.isDirectory())) continue;
      const candidate = path.join(filename, entry.name);
      if (entry.isDirectory() && recursive) directories.push(candidate);
      yield { candidate, directory: entry.isDirectory() };
    }
  }
  return false;
}

const limit = { type: "integer", minimum: 1, maximum: MAX_RESULTS };
const projectPath = { type: "string", maxLength: 4_096 };
const ranges = { type: "integer", minimum: 1, maximum: 1_000_000 };

type PathInput = { path?: string; limit?: number };
type SearchInput = PathInput & { pattern: string };

async function checkedRoot(project: string) {
  const root = await realpath(project);
  const stat = await lstat(project);
  if (!stat.isDirectory() || stat.isSymbolicLink() || path.relative(project, root) !== "") {
    throw new Error("The side chat's project is no longer available.");
  }
  return root;
}

export default function sideChatScope(pi: ExtensionAPI) {
  const main = process.env.BEICHEN_SIDE_CHAT === "1";
  if (!main) return;
  const project = path.resolve(process.cwd());
  pi.registerTool({
    name: "read", label: "Read project file", description: "Read line ranges or a supported image in the selected project.",
    parameters: { type: "object", properties: { path: projectPath, offset: ranges, limit },
      required: ["path"], additionalProperties: false },
    async execute(_id, input, signal) {
      const params = input as PathInput & { path: string; offset?: number };
      const root = await checkedRoot(project);
      const bytes = await readFile(root, params.path, MAX_FILE, signal);
      const mimeType = imageType(bytes);
      if (mimeType) return { content: [{ type: "image", mimeType, data: bytes.toString("base64") }], details: undefined };
      if (bytes.includes(0)) throw new Error("Only text and supported images can be read in the side chat.");
      const lines = decoder.decode(bytes).split(/\r\n|\r|\n/);
      const start = (params.offset ?? 1) - 1;
      const slice = lines.slice(start, start + (params.limit ?? 120)).map((line, index) => String(start + index + 1) + ": " + line.slice(0, MAX_LINE));
      return boundedText(slice, lines.length > start + slice.length);
    },
  });
  pi.registerTool({
    name: "ls", label: "List project directory", description: "List entries in a directory inside the selected project.",
    parameters: { type: "object", properties: { path: projectPath, limit }, additionalProperties: false },
    async execute(_id, input, signal) {
      const params = input as PathInput;
      const root = await checkedRoot(project);
      const { filename, stat } = await checkedPath(root, params.path ?? ".");
      if (!stat.isDirectory()) throw new Error("Choose a project directory.");
      const output: string[] = [];
      for await (const entry of visit(root, filename, false, signal)) {
        if (output.length >= (params.limit ?? MAX_RESULTS)) return boundedText(output.sort(), true);
        output.push(path.basename(entry.candidate) + (entry.directory ? "/" : ""));
      }
      return boundedText(output.sort());
    },
  });
  pi.registerTool({
    name: "find", label: "Find project files", description: "Find non-protected project files by glob within the selected directory.",
    parameters: { type: "object", properties: { pattern: { type: "string" }, path: projectPath, limit },
      required: ["pattern"], additionalProperties: false },
    async execute(_id, input, signal) {
      const params = input as SearchInput;
      const root = await checkedRoot(project);
      const { filename, stat } = await checkedPath(root, params.path ?? ".");
      if (!stat.isDirectory()) throw new Error("Choose a project directory.");
      const pattern = checkGlob(params.pattern);
      const output: string[] = [];
      const entries = visit(root, filename, true, signal);
      try {
        for (;;) {
          const step = await entries.next();
          if (step.done) return boundedText(output.sort(), step.value);
          if (step.value.directory) continue;
          const relative = path.relative(filename, step.value.candidate).split(path.sep).join("/");
          if (!path.posix.matchesGlob(relative, pattern) && (pattern.includes("/") || !path.posix.matchesGlob(path.posix.basename(relative), pattern))) continue;
          if (output.length >= (params.limit ?? MAX_RESULTS)) return boundedText(output.sort(), true);
          output.push(relative);
        }
      } finally {
        await entries.return(false);
      }
    },
  });
  pi.registerTool({
    name: "grep", label: "Search project text", description: "Find literal text in project files. Optional glob and case-insensitive matching.",
    parameters: { type: "object", properties: { pattern: { type: "string", minLength: 1, maxLength: 500 },
      path: projectPath, glob: { type: "string" }, ignoreCase: { type: "boolean" }, limit },
      required: ["pattern"], additionalProperties: false },
    async execute(_id, input, signal) {
      const params = input as SearchInput & { glob?: string; ignoreCase?: boolean };
      const root = await checkedRoot(project);
      const { filename, stat } = await checkedPath(root, params.path ?? ".");
      const pattern = params.ignoreCase ? params.pattern.toLowerCase() : params.pattern;
      if (/[\r\n\0]/.test(pattern)) throw new Error("Search for text on one line.");
      const glob = params.glob ? checkGlob(params.glob) : undefined;
      const output: string[] = [];
      let total = 0;
      async function scan(file: string) {
        const relative = path.relative(root, file).split(path.sep).join("/");
        if (glob && !path.posix.matchesGlob(relative, glob) && (glob.includes("/") || !path.posix.matchesGlob(path.posix.basename(relative), glob))) return false;
        let text: string;
        try {
          const bytes = await readFile(root, file, MAX_SEARCH_FILE, signal);
          total += bytes.length;
          if (total > MAX_SEARCH_BYTES) return true;
          if (bytes.includes(0)) return false;
          text = decoder.decode(bytes);
        } catch {
          signal?.throwIfAborted();
          return false;
        }
        for (const [number, line] of text.split(/\r\n|\r|\n/).entries()) {
          if (!(params.ignoreCase ? line.toLowerCase() : line).includes(pattern)) continue;
          if (output.length >= (params.limit ?? 90)) return true;
          output.push(relative + ":" + String(number + 1) + ": " + line.slice(0, MAX_LINE));
        }
        return false;
      }
      if (!stat.isDirectory()) return boundedText(output, await scan(filename));
      const entries = visit(root, filename, true, signal);
      try {
        for (;;) {
          const step = await entries.next();
          if (step.done) return boundedText(output, step.value);
          if (!step.value.directory && await scan(step.value.candidate)) return boundedText(output, true);
        }
      } finally {
        await entries.return(false);
      }
    },
  });
  pi.on("tool_call", (event) => TOOLS.has(event.toolName) ? undefined : { block: true, reason: "Side chat tools are read-only." });
  pi.registerCommand("beichen-side-chat-scope", {
    description: "Side chat scope verification",
    handler: async (_args, ctx) => ctx.ui.notify("Read-only side chat", "info"),
  });
}
