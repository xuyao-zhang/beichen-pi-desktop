/**
 * Slash command menu model for the workbench composer.
 *
 * The menu opens while the whole draft is a single "/name" token. Commands are
 * registered by the composer with the action they run; this module only decides
 * which ones match, how they are grouped and what the composer should do with a
 * choice. It has no runtime imports so it stays testable under plain Node.
 */

export type SlashGroup = "session" | "collaborate" | "workflow" | "workspace" | "extension";

export const SLASH_GROUP_ORDER: readonly SlashGroup[] = ["session", "collaborate", "workflow", "workspace", "extension"];

export interface SlashCommand {
  /** Stable id, also used for the option element id. */
  id: string;
  /** Command name without the leading slash. */
  name: string;
  group: SlashGroup;
  description: string;
  /** Other names that also match, such as "branch" for "fork". */
  aliases?: readonly string[];
  /** Placeholder for arguments, shown after the name ("<question>"). */
  argumentHint?: string;
  /**
   * "run" executes immediately and clears the draft.
   * "insert" replaces the draft with "/name " so arguments can be typed and sent.
   */
  mode: "run" | "insert";
  /** Source label for extension, prompt and skill commands. */
  source?: string;
  run?: () => void;
}

export interface SlashSection {
  group: SlashGroup;
  commands: SlashCommand[];
}

/** The query typed after "/" while the draft is a single command token, or null when the menu should stay closed. */
export function slashQuery(draft: string): string | null {
  const match = /^\/([^\s/]*)$/u.exec(draft);
  return match ? match[1] : null;
}

function rank(command: SlashCommand, query: string) {
  if (!query) return 0;
  const needle = query.toLocaleLowerCase();
  const names = [command.name, ...(command.aliases ?? [])].map((name) => name.toLocaleLowerCase());
  if (names.some((name) => name === needle)) return 0;
  if (names.some((name) => name.startsWith(needle))) return 1;
  if (names.some((name) => name.split(/[-:_]/u).some((part) => part.startsWith(needle)))) return 2;
  if (names.some((name) => name.includes(needle))) return 3;
  if (command.description.toLocaleLowerCase().includes(needle)) return 4;
  return -1;
}

/**
 * Filter and group commands. Groups keep a fixed order; inside a group, exact and
 * prefix matches come first and registration order breaks ties. Duplicate names
 * keep the first registration, so built-in commands shadow extension commands.
 */
export function slashSections(commands: readonly SlashCommand[], query: string, limit = 60): SlashSection[] {
  const seen = new Set<string>();
  const scored: { command: SlashCommand; score: number; order: number }[] = [];
  const needle = query.trim().toLocaleLowerCase();
  const showInternalDiagnostics = needle.startsWith("beichen");
  commands.forEach((command, order) => {
    const key = command.name.toLocaleLowerCase();
    if (!command.name || seen.has(key)) return;
    if (command.group === "extension" && /^beichen[-_:]/i.test(key) && !showInternalDiagnostics) return;
    seen.add(key);
    const score = rank(command, query);
    if (score >= 0) scored.push({ command, score, order });
  });
  const sections: SlashSection[] = [];
  let remaining = limit;
  for (const group of SLASH_GROUP_ORDER) {
    if (remaining <= 0) break;
    const members = scored.filter((entry) => entry.command.group === group)
      .sort((left, right) => left.score - right.score || left.order - right.order)
      .slice(0, remaining)
      .map((entry) => entry.command);
    if (members.length) sections.push({ group, commands: members });
    remaining -= members.length;
  }
  return sections;
}

export function flattenSlashSections(sections: readonly SlashSection[]) {
  return sections.flatMap((section) => section.commands);
}

/** Index of the best match: an exact name first, otherwise the first visible option. */
export function preferredSlashIndex(options: readonly SlashCommand[], query: string) {
  const needle = query.toLocaleLowerCase();
  const exact = options.findIndex((command) => command.name.toLocaleLowerCase() === needle
    || (command.aliases ?? []).some((alias) => alias.toLocaleLowerCase() === needle));
  return exact >= 0 ? exact : 0;
}

/** Draft text the composer keeps after the command is chosen. */
export function slashDraftAfter(command: SlashCommand) {
  return command.mode === "insert" ? "/" + command.name + " " : "";
}

/** Pi runtime commands (extensions, prompt templates, skills) are sent as prompt text, so choosing one inserts it. */
export function piSlashCommands(entries: readonly { name: string; description?: string; source?: string }[]): SlashCommand[] {
  return entries.filter((entry) => /^[^\s/]+$/u.test(entry.name)).map((entry) => ({
    id: "pi-" + entry.name,
    name: entry.name,
    group: "extension" as const,
    description: entry.description?.trim() || "",
    source: entry.source,
    mode: "insert" as const,
  }));
}

type Bilingual = { en: string; zh: string };
interface BuiltinSpec {
  name: string;
  group: SlashGroup;
  mode: SlashCommand["mode"];
  description: Bilingual;
  aliases?: readonly string[];
  argumentHint?: Bilingual;
}

/** Commands the composer itself understands. "insert" commands are parsed by the send path; "run" commands act locally. */
const BUILTIN_SLASH = [
  { name: "new", group: "session", mode: "run", aliases: ["clear"],
    description: { en: "Start a new session in this workspace", zh: "在当前工作区开始新会话" } },
  { name: "fork", group: "session", mode: "run", aliases: ["branch"],
    description: { en: "Fork this session from the latest message", zh: "从最新消息分叉当前会话" } },
  { name: "rewind", group: "session", mode: "run",
    description: { en: "Restore code or conversation to an earlier checkpoint", zh: "将代码或对话回退到之前的检查点" } },
  { name: "compact", group: "session", mode: "run",
    description: { en: "Compact the conversation with Pi's native summary", zh: "用 Pi 原生摘要压缩对话" } },
  { name: "btw", group: "collaborate", mode: "insert", argumentHint: { en: "<question>", zh: "<问题>" },
    description: { en: "Ask a side question without interrupting the task", zh: "提一个旁支问题，不打断主任务" } },
  { name: "grill-me", group: "collaborate", mode: "insert", argumentHint: { en: "[topic]", zh: "[主题]" },
    description: { en: "Hold a decision interview before work starts", zh: "开工前进行一次决策访谈" } },
  { name: "plan", group: "workflow", mode: "insert", argumentHint: { en: "<goal>", zh: "<目标>" },
    description: { en: "Draft a plan to review before it runs", zh: "起草计划，审核后再执行" } },
  { name: "swarm", group: "workflow", mode: "insert", argumentHint: { en: "<goal>", zh: "<目标>" },
    description: { en: "Split a goal into parallel agent tasks", zh: "把目标拆成并行的智能体任务" } },
  { name: "run-workflow", group: "workflow", mode: "insert", argumentHint: { en: "<workflow>", zh: "<工作流>" },
    description: { en: "Run a saved workflow", zh: "运行已保存的工作流" } },
  { name: "generative_ui", group: "collaborate", mode: "insert", argumentHint: { en: "<what to debug>", zh: "<要调试的内容>" },
    description: { en: "Have the agent build interactive debug controls as an artifact", zh: "让智能体生成可交互的调试控件交付物" } },
  { name: "arena", group: "collaborate", mode: "run",
    description: { en: "Compare two models side by side", zh: "双模型同屏对比回答" } },
  { name: "mission", group: "workflow", mode: "run",
    description: { en: "Switch between Code and Agents", zh: "在编码视图与智能体之间切换" } },
  { name: "changes", group: "workspace", mode: "run", aliases: ["diff"],
    description: { en: "Review the current Git changes", zh: "查看当前 Git 变更" } },
  { name: "terminal", group: "workspace", mode: "run",
    description: { en: "Open the integrated terminal", zh: "打开集成终端" } },
  { name: "usage", group: "workspace", mode: "run", aliases: ["context", "cost"],
    description: { en: "Show context and token usage", zh: "查看上下文与 Token 用量" } },
  { name: "model", group: "workspace", mode: "run",
    description: { en: "Choose the model and reasoning level", zh: "选择模型与推理等级" } },
  { name: "settings", group: "workspace", mode: "run", aliases: ["config"],
    description: { en: "Open settings", zh: "打开设置" } },
] as const satisfies readonly BuiltinSpec[];

export type BuiltinSlashName = (typeof BUILTIN_SLASH)[number]["name"];

/**
 * Built-in commands for the handlers the composer can honour right now.
 * A "run" command needs a function; an "insert" command needs `true` (its send path is available).
 */
export function builtinSlashCommands(locale: "en" | "zh", handlers: Partial<Record<BuiltinSlashName, (() => void) | boolean>>): SlashCommand[] {
  const commands: SlashCommand[] = [];
  for (const spec of BUILTIN_SLASH as readonly BuiltinSpec[]) {
    const handler = handlers[spec.name as BuiltinSlashName];
    if (spec.mode === "run" ? typeof handler !== "function" : handler !== true) continue;
    commands.push({
      id: "builtin-" + spec.name,
      name: spec.name,
      group: spec.group,
      mode: spec.mode,
      description: spec.description[locale],
      ...(spec.aliases ? { aliases: spec.aliases } : {}),
      ...(spec.argumentHint ? { argumentHint: spec.argumentHint[locale] } : {}),
      ...(typeof handler === "function" ? { run: handler } : {}),
    });
  }
  return commands;
}

export const SLASH_COPY = {
  en: {
    menu: "Slash commands",
    empty: "No matching commands.",
    hint: "↑↓ move · Enter run · Tab complete · Esc close",
    groups: {
      session: "Session", collaborate: "Collaborate", workflow: "Plan and orchestrate", workspace: "Workspace", extension: "Extensions, prompts and skills",
    } satisfies Record<SlashGroup, string>,
    sources: { extension: "Extension", prompt: "Prompt", skill: "Skill" } as Record<string, string>,
  },
  zh: {
    menu: "斜杠命令",
    empty: "没有匹配的命令。",
    hint: "↑↓ 移动 · Enter 执行 · Tab 补全 · Esc 关闭",
    groups: {
      session: "会话", collaborate: "协作", workflow: "规划与编排", workspace: "工作区", extension: "扩展、提示与技能",
    } satisfies Record<SlashGroup, string>,
    sources: { extension: "扩展", prompt: "提示", skill: "技能" } as Record<string, string>,
  },
};
