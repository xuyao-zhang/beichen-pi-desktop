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

// ---------------------------------------------------------------------------------------------------------
// Round B: plain words for the "Worked for" row and its steps. Tool names such as read, grep or bash are never
// shown; every step has a verb, a target and a result in the person's language.
// ---------------------------------------------------------------------------------------------------------

type Counted = (count: number) => string;
interface KindWords {
  /** The step verb, finished and running. */
  verb: [done: string, running: string];
  /** "30 reads" in the collapsed summary. */
  count: Counted;
  /** "Read 30 files" for a group of steps of one kind. */
  group: Counted;
}
const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
const WORDS: Record<Locale, Record<ToolKind, KindWords>> = {
  en: {
    read: { verb: ["Read", "Reading"], count: (n) => plural(n, "read", "reads"), group: (n) => `Read ${plural(n, "file", "files")}` },
    search: { verb: ["Searched", "Searching"], count: (n) => plural(n, "search", "searches"), group: (n) => `Ran ${plural(n, "search", "searches")}` },
    list: { verb: ["Listed", "Listing"], count: (n) => plural(n, "listing", "listings"), group: (n) => `Listed ${plural(n, "folder", "folders")}` },
    test: { verb: ["Ran tests", "Running tests"], count: (n) => plural(n, "test run", "test runs"), group: (n) => `Ran tests ${n} times` },
    command: { verb: ["Ran command", "Running command"], count: (n) => plural(n, "command", "commands"), group: (n) => `Ran ${plural(n, "command", "commands")}` },
    edit: { verb: ["Edited", "Editing"], count: (n) => plural(n, "edit", "edits"), group: (n) => `Made ${plural(n, "edit", "edits")}` },
    web: { verb: ["Fetched", "Fetching"], count: (n) => plural(n, "web lookup", "web lookups"), group: (n) => `Made ${plural(n, "web lookup", "web lookups")}` },
    other: { verb: ["Used a tool", "Using a tool"], count: (n) => plural(n, "other step", "other steps"), group: (n) => `Used tools ${n} times` },
  },
  zh: {
    read: { verb: ["读取", "读取"], count: (n) => `读取 ${n} 次`, group: (n) => `读取 ${n} 个文件` },
    search: { verb: ["搜索", "搜索"], count: (n) => `搜索 ${n} 次`, group: (n) => `搜索 ${n} 次` },
    list: { verb: ["列出", "列出"], count: (n) => `列目录 ${n} 次`, group: (n) => `列出 ${n} 个目录` },
    test: { verb: ["运行测试", "运行测试"], count: (n) => `测试 ${n} 次`, group: (n) => `运行测试 ${n} 次` },
    command: { verb: ["运行命令", "运行命令"], count: (n) => `运行命令 ${n} 次`, group: (n) => `运行 ${n} 条命令` },
    edit: { verb: ["编辑", "编辑"], count: (n) => `编辑 ${n} 次`, group: (n) => `编辑 ${n} 处` },
    web: { verb: ["访问网页", "访问网页"], count: (n) => `访问网页 ${n} 次`, group: (n) => `访问 ${n} 个网页` },
    other: { verb: ["使用工具", "使用工具"], count: (n) => `其他 ${n} 次`, group: (n) => `使用工具 ${n} 次` },
  },
};

/** The translated verb of one step ("Read", "Ran command"), in its running form while the step has not finished. */
export function toolVerb(locale: Locale, kind: ToolKind, running = false) {
  return WORDS[locale][kind].verb[running ? 1 : 0];
}

/** "30 reads" / "读取 30 次": one entry of the collapsed summary. */
export function toolCountPhrase(locale: Locale, kind: ToolKind, count: number) {
  return WORDS[locale][kind].count(count);
}

/** "Read 30 files" / "读取 30 个文件": the label of a group of steps of one kind. */
export function toolGroupLabel(locale: Locale, kind: ToolKind, count: number) {
  return WORDS[locale][kind].group(count);
}

/** The "Worked for 1m 12s" lead of the collapsed row. */
export function toolWorkedLabel(locale: Locale, summary: Pick<ToolActivitySummary, "running" | "durationMs">) {
  if (summary.running) return locale === "zh" ? "正在工作" : "Working";
  if (summary.durationMs !== null) return locale === "zh" ? `用时 ${formatToolDuration(locale, summary.durationMs)}` : `Worked for ${formatToolDuration(locale, summary.durationMs)}`;
  return locale === "zh" ? "已完成" : "Worked";
}

type RunLike = Pick<ToolRun, "name" | "args" | "status">;

/** Whether the test runs of a turn passed, failed or are still going; undefined when the turn ran no tests. */
export function toolTestOutcome(runs: readonly RunLike[]): "passed" | "failed" | "running" | undefined {
  const tests = runs.filter((run) => classifyToolRun(run) === "test");
  if (!tests.length) return undefined;
  if (tests.some((run) => run.status === "error")) return "failed";
  if (tests.some((run) => run.status === "running")) return "running";
  return "passed";
}

export function toolTestOutcomeLabel(locale: Locale, outcome: "passed" | "failed" | "running") {
  if (locale === "zh") return outcome === "passed" ? "测试通过" : outcome === "failed" ? "测试失败" : "正在测试";
  return outcome === "passed" ? "tests passed" : outcome === "failed" ? "tests failed" : "running tests";
}

/** Steps failed outside the test runs ("1 failed"); a failed test run is reported by the test outcome instead. */
export function toolOtherFailures(runs: readonly RunLike[]) {
  return runs.filter((run) => run.status === "error" && classifyToolRun(run) !== "test").length;
}

export function toolFailedLabel(locale: Locale, count: number) {
  return locale === "zh" ? `${count} 项失败` : `${count} failed`;
}

export type ToolRow = { kind: "step"; run: ToolRun } | { kind: "group"; toolKind: ToolKind; runs: ToolRun[] };

/** Consecutive steps of one kind collapse into a group once there are `minimum` of them (three by default). */
export function groupToolRuns(runs: readonly ToolRun[], minimum = 3): ToolRow[] {
  const rows: ToolRow[] = [];
  let index = 0;
  while (index < runs.length) {
    const kind = classifyToolRun(runs[index]);
    let end = index + 1;
    while (end < runs.length && classifyToolRun(runs[end]) === kind) end += 1;
    if (end - index >= minimum) rows.push({ kind: "group", toolKind: kind, runs: runs.slice(index, end) as ToolRun[] });
    else for (let at = index; at < end; at += 1) rows.push({ kind: "step", run: runs[at] });
    index = end;
  }
  return rows;
}

const countLines = (value: string) => value ? value.replace(/\r?\n$/, "").split(/\r?\n/).length : 0;

/** Added and removed lines of an edit step, read from its own arguments (old and new text, a written file, or a patch). */
export function toolEditStats(run: Pick<ToolRun, "name" | "args">): { added: number; removed: number } | undefined {
  if (classifyToolRun(run) !== "edit") return undefined;
  const args = record(run.args);
  let added = 0;
  let removed = 0;
  const pair = (item: Record<string, unknown>) => {
    added += countLines(text(item.newText) || text(item.new_string) || text(item.newString) || text(item.new_str) || text(item.content));
    removed += countLines(text(item.oldText) || text(item.old_string) || text(item.oldString) || text(item.old_str));
  };
  if (Array.isArray(args.edits)) for (const edit of args.edits) pair(record(edit));
  else pair(args);
  const patch = text(args.patch) || text(args.input) || text(args.diff);
  if (patch && !added && !removed) {
    for (const line of patch.split(/\r?\n/)) {
      if (/^\+(?!\+\+)/.test(line)) added += 1;
      else if (/^-(?!--)/.test(line)) removed += 1;
    }
  }
  return added || removed ? { added, removed } : undefined;
}

/** "42 passed" / "42 通过" from a test run's output, when it says so. */
export function toolTestPassed(locale: Locale, output: string) {
  const match = /(\d[\d,]*)\s+(?:passed|passing|通过)/i.exec(output);
  if (!match) return undefined;
  return locale === "zh" ? `${match[1]} 通过` : `${match[1]} passed`;
}

/** A long path shortened in the middle, so its start and its file name both stay readable. */
export function middleEllipsis(value: string, limit = 64) {
  if (value.length <= limit) return value;
  const head = Math.ceil((limit - 1) * 0.35);
  return `${value.slice(0, head)}…${value.slice(value.length - (limit - 1 - head))}`;
}
