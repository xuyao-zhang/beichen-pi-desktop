import type { Locale, ToolRun } from "./types.ts";

/**
 * Pure aggregation for the Code transcript's collapsible tool line.
 * A long exploration turn (dozens of reads and searches, a test run and an
 * edit) collapses into one summary row whose counts add up to the number of
 * actual tool calls; every step keeps its own original arguments and output.
 */
export type ToolKind = "read" | "search" | "list" | "test" | "command" | "edit" | "web" | "other";

export const TOOL_KIND_ORDER: ToolKind[] = ["read", "search", "list", "test", "command", "edit", "web", "other"];

const READ = new Set(["read", "read_file", "view", "cat", "beichen_recall_tool_result", "document_read", "beichen_document_read"]);
const SEARCH = new Set(["grep", "glob", "find", "search", "rg", "ripgrep", "codebase_search", "workspace_search"]);
const LIST = new Set(["ls", "list", "list_dir", "list_directory", "tree"]);
const COMMAND = new Set(["bash", "powershell", "shell", "terminal", "exec", "run", "command"]);
const EDIT = new Set(["write", "edit", "apply_patch", "multiedit", "multi_edit", "create_file", "str_replace", "notebook_edit"]);
const WEB = /^(web[_-]?(search|fetch|read)|fetch|browser[_-]?\w*|beichen_web_\w*)$/;

// Commands that run a project's test suite. Matching is word-bounded and
// tolerant of package-manager prefixes, flags and Windows launchers.
const TEST_COMMAND = new RegExp([
  String.raw`\b(?:npm|pnpm|yarn|bun)(?:\.cmd)?\s+(?:run\s+)?test(?::[\w:-]+)?\b`,
  String.raw`\bnode(?:\.exe)?\s+(?:[^|;&]*\s)?--test\b`,
  String.raw`\b(?:npx\s+)?(?:vitest|jest|mocha|ava|playwright\s+test|cypress\s+run)\b`,
  String.raw`\b(?:python3?\s+-m\s+)?pytest\b`,
  String.raw`\b(?:go|cargo|dotnet|swift|deno|bun|zig)\s+test\b`,
  String.raw`\b(?:mvn|mvnw|gradle|gradlew)(?:\.\w+)?\b[^|;&]*\btest\b`,
  String.raw`\b(?:ctest|phpunit|rspec|tox|nox)\b`,
  String.raw`\bInvoke-Pester\b`,
].join("|"), "i");

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function text(value: unknown) {
  return typeof value === "string" ? value : "";
}

/** The shell command a run executed, when it is a command tool. */
export function toolRunCommand(run: Pick<ToolRun, "args">) {
  const args = record(run.args);
  return text(args.command) || text(args.cmd) || text(args.script);
}

export function classifyToolRun(run: Pick<ToolRun, "name" | "args">): ToolKind {
  const name = run.name.trim().toLowerCase();
  if (READ.has(name)) return "read";
  if (SEARCH.has(name)) return "search";
  if (LIST.has(name)) return "list";
  if (EDIT.has(name)) return "edit";
  if (COMMAND.has(name)) return TEST_COMMAND.test(toolRunCommand(run)) ? "test" : "command";
  if (WEB.test(name)) return "web";
  return "other";
}

function singleLine(value: string, limit: number) {
  const flat = value.replace(/\s+/g, " ").trim();
  return flat.length > limit ? `${flat.slice(0, limit - 1).trimEnd()}…` : flat;
}

/** Short human-readable target of a step: the path, pattern, command or URL it acted on. */
export function toolRunDetail(run: Pick<ToolRun, "name" | "args">, limit = 96) {
  const args = record(run.args);
  const path = text(args.path) || text(args.file_path) || text(args.filePath) || text(args.file);
  const kind = classifyToolRun(run);
  if (kind === "command" || kind === "test") return singleLine(toolRunCommand(run), limit);
  if (kind === "search") {
    const pattern = text(args.pattern) || text(args.query) || text(args.glob) || text(args.regex);
    return singleLine([pattern, path].filter(Boolean).join(" · "), limit);
  }
  if (kind === "web") return singleLine(text(args.url) || text(args.query) || path, limit);
  if (kind === "edit" && Array.isArray(args.edits) && !path) {
    const files = new Set(args.edits.map((edit) => text(record(edit).path)).filter(Boolean));
    return singleLine([...files].join(", "), limit);
  }
  if (path) return singleLine(path, limit);
  const first = Object.values(args).find((value) => typeof value === "string" && value.trim());
  return typeof first === "string" ? singleLine(first, limit) : "";
}

export interface ToolActivitySummary {
  total: number;
  counts: Array<{ kind: ToolKind; count: number }>;
  running: number;
  failed: number;
  /** Elapsed wall time across the steps, when every step reported both ends. */
  durationMs: number | null;
  status: "running" | "error" | "idle";
}

export function summarizeToolRuns(runs: readonly ToolRun[]): ToolActivitySummary {
  const tally = new Map<ToolKind, number>();
  let running = 0;
  let failed = 0;
  let startedAt = Infinity;
  let endedAt = 0;
  for (const run of runs) {
    const kind = classifyToolRun(run);
    tally.set(kind, (tally.get(kind) ?? 0) + 1);
    if (run.status === "running") running += 1;
    if (run.status === "error") failed += 1;
    if (typeof run.startedAt === "number") startedAt = Math.min(startedAt, run.startedAt);
    if (typeof run.endedAt === "number") endedAt = Math.max(endedAt, run.endedAt);
  }
  const counts = TOOL_KIND_ORDER.filter((kind) => tally.has(kind)).map((kind) => ({ kind, count: tally.get(kind) ?? 0 }));
  return {
    total: runs.length,
    counts,
    running,
    failed,
    durationMs: !running && Number.isFinite(startedAt) && endedAt > startedAt ? endedAt - startedAt : null,
    status: failed ? "error" : running ? "running" : "idle",
  };
}

const KIND_LABELS: Record<Locale, Record<ToolKind, string>> = {
  en: { read: "Read", search: "Searched", list: "Listed", test: "Tests", command: "Commands", edit: "Edits", web: "Web", other: "Other" },
  zh: { read: "读取", search: "检索", list: "列目录", test: "测试", command: "命令", edit: "编辑", web: "网页", other: "其他" },
};

export function toolKindLabel(locale: Locale, kind: ToolKind) {
  return KIND_LABELS[locale][kind];
}

/** Sentence used as the summary's accessible name, e.g. "Tool activity: Read 30, Searched 10, Tests 1". */
export function describeToolSummary(locale: Locale, heading: string, summary: ToolActivitySummary) {
  const parts = summary.counts.map(({ kind, count }) => `${toolKindLabel(locale, kind)} ${count}`);
  const separator = locale === "zh" ? "，" : ", ";
  const colon = locale === "zh" ? "：" : ": ";
  const failures = summary.failed ? (locale === "zh" ? `，失败 ${summary.failed}` : `, ${summary.failed} failed`) : "";
  return `${heading}${colon}${parts.join(separator)}${failures}`;
}

export function formatToolDuration(locale: Locale, milliseconds: number) {
  if (milliseconds < 1000) return locale === "zh" ? `${Math.round(milliseconds)} 毫秒` : `${Math.round(milliseconds)} ms`;
  const seconds = milliseconds / 1000;
  if (seconds < 60) return locale === "zh" ? `${seconds.toFixed(1)} 秒` : `${seconds.toFixed(1)} s`;
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60);
  return locale === "zh" ? `${minutes} 分 ${rest} 秒` : `${minutes}m ${rest}s`;
}
