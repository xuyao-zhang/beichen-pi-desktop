import { useEffect, useMemo, useState } from "react";
import { Keycaps } from "./design/Keycaps.tsx";
import { KeyHints } from "./design/KeyHints.tsx";
import { AppWindow, Archive, Bell, Boxes, CheckCheck, Clock, Cpu, FileText, Gauge, GitBranch, GitCompare, GitFork, GitPullRequest, Globe, Keyboard,
  Languages, Maximize2, MessageCircleQuestion, MessageSquare, MessagesSquare, PanelLeft, PanelRight, PenLine, Puzzle, Radar, RotateCcw, ScanSearch,
  ScrollText, Search, Settings, Settings2, Shapes, ShieldCheck, Shrink, SlidersHorizontal, Slash, Sparkles, Square, SquarePen, SquareTerminal, SunMoon,
  Swords, Rows3, Undo2, Workflow, type LucideIcon } from "lucide-react";
import { WorkbenchDialog } from "./WorkbenchControls";
import { copyOf, PAGE_COPY, searchSettings } from "./settings/catalog.ts";
import type { WorkbenchText } from "./workbenchCopy";
import { matchesWorkbenchQuery } from "./workbenchState";
import type { Locale } from "./types";
import { keyboardCopy } from "./keyboard/keyboardCopy.ts";
import { COMMAND_SCOPES, nextCommandScope, parseCommandQuery, type CommandScope } from "./keyboard/commandScopes.ts";
import "./keyboard/keyboard.css";
import "./welcome/surfaceCraft.css";

export interface WorkbenchCommand {
  id: string;
  label: string;
  /** Heading the entry is listed under; actions default to the command group, results to sessions. */
  group?: string;
  detail?: string;
  shortcut?: string;
  /** The command center scope the entry belongs to (actions by default; results are sessions). */
  scope?: Exclude<CommandScope, "all">;
  action: () => void;
}

interface QuickPrefixSpec {
  id: string;
  token: string;
  wave4Action: "arena" | "context-xray" | "airgap-toggle" | "local-radar" | "skill-distill" | "branch-dag";
  icon: LucideIcon;
  shortcut?: string;
  zh: { label: string; detail: string; peek: string };
  en: { label: string; detail: string; peek: string };
}

const WAVE4_PREFIX_SPECS: readonly QuickPrefixSpec[] = [
  {
    id: "wave4-arena",
    token: "arena",
    wave4Action: "arena",
    icon: Swords,
    shortcut: "Ctrl+Shift+A",
    zh: {
      label: "双模型竞技场",
      detail: "> arena · 并排对比本地与云端模型",
      peek: "在只读隔离快照中同时流式运行两个模型，对比首字延迟、生成速度、差异与费用，一键采纳胜者。",
    },
    en: {
      label: "Multi-model Arena",
      detail: "> arena · Compare two models side-by-side",
      peek: "Stream two models concurrently in read-only isolated snapshot mode with live diff, TTFT, tok/s, and 1-click winner promotion.",
    },
  },
  {
    id: "wave4-xray",
    token: "xray",
    wave4Action: "context-xray",
    icon: ScanSearch,
    shortcut: "Ctrl+Shift+X",
    zh: {
      label: "上下文透视 X-Ray",
      detail: "> xray · 查看 KV 缓存边界并精简上下文",
      peek: "可视化查看 Zone 0 / Zone 1 / Zone 2 上下文占用与 KV 缓存边界，支持零 LLM 可逆掩码折叠旧输出。",
    },
    en: {
      label: "Context X-Ray",
      detail: "> xray · Inspect KV cache boundary and mask outputs",
      peek: "Inspect Zone 0 / Zone 1 / Zone 2 token breakdown and KV cache boundary, with lossless zero-LLM Observation Masking.",
    },
  },
  {
    id: "wave4-airgap",
    token: "airgap",
    wave4Action: "airgap-toggle",
    icon: ShieldCheck,
    zh: {
      label: "切换纯本地离线模式",
      detail: "> airgap · 阻断云端 API 与联网工具",
      peek: "在纯本地 Air-Gap 与智能混合模式之间一键切换；离线模式下将锁定所有非回环出网请求。",
    },
    en: {
      label: "Toggle Air-Gap local mode",
      detail: "> airgap · Block cloud APIs and web tools",
      peek: "Switch between strict Air-Gapped local-only mode and Smart Hybrid cascade. Air-Gap fails closed on non-loopback traffic.",
    },
  },
  {
    id: "wave4-radar",
    token: "radar",
    wave4Action: "local-radar",
    icon: Radar,
    shortcut: "Ctrl+Shift+G",
    zh: {
      label: "扫描本机推理引擎",
      detail: "> radar · 探测 Ollama / llama.cpp / LM Studio / vLLM",
      peek: "快速探测本机回环推理引擎、实际加载上下文窗口与显存占用，并支持一键接入模型。",
    },
    en: {
      label: "Scan local inference engines",
      detail: "> radar · Probe Ollama / llama.cpp / LM Studio / vLLM",
      peek: "Probe local loopback runtimes for loaded context length and VRAM status, then adopt a model in one click.",
    },
  },
  {
    id: "wave4-distill",
    token: "distill",
    wave4Action: "skill-distill",
    icon: Sparkles,
    zh: {
      label: "提炼当前会话为技能",
      detail: "> distill · 离线提炼 SKILL.md 并保存至技能库",
      peek: "确定性剔除失败重试、提取避坑规则并参数化路径，生成通过格式校验的 SKILL.md 并可导出技能包。",
    },
    en: {
      label: "Distill session into skill",
      detail: "> distill · Generate SKILL.md offline and save",
      peek: "Deterministically prune retries, extract pitfalls, parameterize paths, validate SKILL.md, and save to Customize › Skills.",
    },
  },
  {
    id: "wave4-branch",
    token: "branch",
    wave4Action: "branch-dag",
    icon: GitBranch,
    zh: {
      label: "会话分支时间轴",
      detail: "> branch · 浏览分支树与代码检查点",
      peek: "打开对话与文件检查点时间旅行分支树，使用方向键快速穿梭与回溯。",
    },
    en: {
      label: "Conversation branch timeline",
      detail: "> branch · Navigate branch DAG and checkpoints",
      peek: "Open the unified conversation and code checkpoint DAG scrubber with arrow-key branch navigation.",
    },
  },
];

function dispatchWave4Command(action: QuickPrefixSpec["wave4Action"]) {
  window.dispatchEvent(
    new CustomEvent("beichen:wave4-command", {
      detail: { action, open: action === "airgap-toggle" ? undefined : true },
    }),
  );
}

/** One 16 px icon per entry, by kind: the action's own icon, a chat bubble for sessions, a file or gear for results, a slash for commands. */
const ACTION_ICONS: Record<string, LucideIcon> = {
  composer: PenLine, "new-session": SquarePen, "new-managed": GitFork, "new-window": AppWindow, settings: Settings, "settings-appearance": SunMoon,
  "settings-keyboard": Keyboard, language: Languages, locale: Languages, model: Cpu, plugins: Puzzle, customize: Puzzle, navigation: PanelLeft,
  inspector: PanelRight, worktrees: GitFork, files: FileText, documents: FileText, changes: GitCompare, "code-review": ScanSearch, index: Search,
  rules: ScrollText, skills: Sparkles, ecosystem: Boxes, archives: Archive, rewind: Undo2, browser: Globe, "browser-verification": ShieldCheck, web: Globe,
  operator: MessageCircleQuestion, artifacts: Shapes, publish: GitPullRequest, "side-chat": MessagesSquare, terminal: SquareTerminal, maximize: Maximize2,
  "restore-pane": RotateCcw, view: Radar, automation: Clock, workflows: Workflow, fork: GitBranch, compact: Shrink, "attention-next": Bell,
  "attention-read": CheckCheck, usage: Gauge, theme: SunMoon, density: Rows3, stop: Square, shortcuts: Keyboard,
  "wave4-arena": Swords, "wave4-xray": ScanSearch, "wave4-airgap": ShieldCheck, "wave4-radar": Radar, "wave4-distill": Sparkles, "wave4-branch": GitBranch,
};

function entryIcon(entry: WorkbenchCommand): LucideIcon {
  if (entry.scope === "files") return FileText;
  if (entry.scope === "settings") return Settings2;
  if (entry.scope === "worktrees") return GitFork;
  if (entry.id.startsWith("session-")) return MessageSquare;
  if (entry.id.startsWith("profile-")) return SlidersHorizontal;
  return ACTION_ICONS[entry.id] ?? Slash;
}

export function WorkbenchCommandCenter({
  text, locale = "en", actions, results, query, busy, onQuery, close, onSetting, fileSearch, onFile,
}: {
  /** Opens Settings at a page (Settings scope; entries come from the Settings catalog search). */
  onSetting?: (page: string, anchor?: string) => void;
  /** Workspace file search (Files scope) and what choosing a file does. */
  fileSearch?: (query: string) => Promise<string[]>;
  onFile?: (path: string) => void;
  text: WorkbenchText;
  locale?: Locale;
  actions: WorkbenchCommand[];
  results: WorkbenchCommand[];
  query: string;
  busy: boolean;
  /** Receives the search text without a scope prefix (it drives the session search). */
  onQuery: (query: string) => void;
  close: () => void;
}) {
  const keys = keyboardCopy(locale);
  const [activeId, setActiveId] = useState("");
  const [raw, setRaw] = useState(query);
  const [chosenScope, setChosenScope] = useState<CommandScope>("all");
  const parsed = parseCommandQuery(raw);
  const scope = parsed.scope ?? chosenScope;
  const inScope = (entryScope: Exclude<CommandScope, "all">) => scope === "all" || scope === entryScope;

  const wave4Commands = useMemo<WorkbenchCommand[]>(() => {
    const groupLabel = locale === "zh" ? "快捷指令" : "Quick commands";
    return WAVE4_PREFIX_SPECS.map((spec) => {
      const copy = locale === "zh" ? spec.zh : spec.en;
      return {
        id: spec.id,
        label: copy.label,
        detail: copy.detail,
        shortcut: spec.shortcut,
        group: groupLabel,
        scope: "actions" as const,
        action: () => dispatchWave4Command(spec.wave4Action),
      };
    });
  }, [locale]);

  const normalizedQuery = parsed.text.trim().toLowerCase();
  const matchingWave4 = inScope("actions")
    ? wave4Commands.filter((entry) => {
      const spec = WAVE4_PREFIX_SPECS.find((item) => item.id === entry.id);
      return matchesWorkbenchQuery(parsed.text, entry.label, `${entry.detail ?? ""} ${spec?.token ?? ""}`);
    })
    : [];
  const exactPrefixHit = parsed.scope === "actions" && normalizedQuery
    ? matchingWave4.find((entry) => {
      const spec = WAVE4_PREFIX_SPECS.find((item) => item.id === entry.id);
      return spec && (spec.token === normalizedQuery || spec.token.startsWith(normalizedQuery));
    })
    : undefined;

  const matching = actions.filter((action) => inScope(action.scope ?? "actions") &&
    matchesWorkbenchQuery(parsed.text, action.label, action.detail ?? ""));
  const matchingActions = matching.filter((action) => !action.group).map((action) => ({ ...action, group: text.commandActions }));
  // Contributed groups (plugin commands) and Worktree checkouts follow the sessions: actions, sessions, the rest.
  const extras = matching.filter((action) => action.group);
  const matchingResults = inScope("sessions") ? results.map((result) => ({ ...result, group: result.group ?? text.navigation })) : [];
  // Files: the workspace index, as you type. Settings: the Settings catalog's own search.
  const [files, setFiles] = useState<{ query: string; paths: string[] }>({ query: "", paths: [] });
  const fileQuery = inScope("files") && fileSearch && parsed.text.trim().length >= 2 ? parsed.text.trim() : "";
  useEffect(() => {
    if (!fileQuery || !fileSearch) return;
    let live = true;
    const timer = window.setTimeout(() => {
      void fileSearch(fileQuery).then((paths) => { if (live) setFiles({ query: fileQuery, paths }); }, () => undefined);
    }, 120);
    return () => { live = false; window.clearTimeout(timer); };
  }, [fileQuery, fileSearch]);
  const keysCopy = keyboardCopy(locale);
  const fileEntries: WorkbenchCommand[] = fileQuery && files.query === fileQuery && onFile ? files.paths.slice(0, 12).map((path) => ({
    id: `file-${path}`, label: path.split(/[\\/]/).at(-1) ?? path, detail: path, group: keysCopy.scopes.files, scope: "files" as const,
    action: () => onFile(path) })) : [];
  const settingEntries: WorkbenchCommand[] = inScope("settings") && onSetting && parsed.text.trim()
    ? searchSettings(parsed.text).slice(0, 8).map((entry) => ({ id: `setting-${entry.id}`, label: copyOf(entry.label, locale),
      detail: copyOf(PAGE_COPY[entry.page].title, locale), group: keysCopy.scopes.settings, scope: "settings" as const,
      action: () => onSetting(entry.page, entry.id) })) : [];

  const orderedWave4 = exactPrefixHit
    ? [exactPrefixHit, ...matchingWave4.filter((item) => item.id !== exactPrefixHit.id)]
    : matchingWave4;

  const entries = [
    ...(parsed.scope === "actions" || exactPrefixHit ? orderedWave4 : []),
    ...matchingActions.filter((entry) => entry.scope !== "worktrees"),
    ...matchingResults,
    ...(parsed.scope === "actions" || exactPrefixHit ? [] : orderedWave4),
    ...extras.filter((entry) => entry.scope !== "worktrees"),
    ...fileEntries,
    ...settingEntries,
    ...matching.filter((entry) => entry.scope === "worktrees")
      .map((entry) => ({ ...entry, group: entry.group ?? text.commandActions })),
  ];

  const groups: { label: string; items: { entry: WorkbenchCommand; index: number }[] }[] = [];
  entries.forEach((entry, index) => {
    const label = entry.group ?? "";
    const last = groups[groups.length - 1];
    if (last?.label === label) last.items.push({ entry, index });
    else groups.push({ label, items: [{ entry, index }] });
  });
  const selectedIndex = Math.max(0, entries.findIndex((entry) => entry.id === activeId));
  const selected = entries[selectedIndex];
  const selectedSpec = selected ? WAVE4_PREFIX_SPECS.find((item) => item.id === selected.id) : undefined;
  const peekDescription = selectedSpec
    ? (locale === "zh" ? selectedSpec.zh.peek : selectedSpec.en.peek)
    : (selected?.detail || (locale === "zh" ? "按 Enter 立即执行此操作。" : "Press Enter to run this command."));

  const choose = (entry: WorkbenchCommand) => {
    close();
    entry.action();
  };
  const changeQuery = (value: string) => {
    setActiveId("");
    setRaw(value);
    onQuery(parseCommandQuery(value).text);
  };
  const changeScope = (next: CommandScope) => {
    setActiveId("");
    setChosenScope(next);
    // A typed prefix would override the chosen scope, so it is dropped when the scope changes.
    if (parsed.scope) changeQuery(parsed.text);
  };

  return (
    <WorkbenchDialog label={text.commands} close={close} className="wb-command-center wb-command-center--enhanced">
      <div className="wb-command-input">
        <Search size={18} />
        <input
          autoFocus
          role="combobox"
          aria-expanded={true}
          aria-controls="wb-command-results"
          aria-autocomplete="list"
          aria-describedby="wb-command-scope-status"
          aria-activedescendant={selected ? `wb-command-${selectedIndex}` : undefined}
          aria-label={text.find}
          placeholder={locale === "zh" ? `${text.find}（支持 > arena · > xray · > airgap · > distill）` : `${text.find} (try > arena · > xray · > airgap · > distill)`}
          value={raw}
          onChange={(event) => changeQuery(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Tab" && !event.ctrlKey && !event.altKey && !event.metaKey) {
              // Tab and Shift+Tab switch the scope; Esc (or the close button) leaves the dialog.
              event.preventDefault();
              changeScope(nextCommandScope(scope, event.shiftKey ? -1 : 1));
              return;
            }
            if (!entries.length) return;
            if (event.key === "Enter") {
              event.preventDefault();
              choose(selected);
            } else if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "PageDown" || event.key === "PageUp"
              || ((event.key === "Home" || event.key === "End") && event.ctrlKey)) {
              event.preventDefault();
              const last = entries.length - 1;
              const next = event.key === "Home" ? 0 : event.key === "End" ? last
                : event.key === "PageDown" ? Math.min(last, selectedIndex + 8) : event.key === "PageUp" ? Math.max(0, selectedIndex - 8)
                  : (selectedIndex + entries.length + (event.key === "ArrowDown" ? 1 : -1)) % entries.length;
              setActiveId(entries[next].id);
              document.getElementById(`wb-command-${next}`)?.scrollIntoView({ block: "nearest" });
            }
          }}
        />
      </div>
      <div className="wb-command-prefix-bar" data-testid="command-prefix-bar">
        {WAVE4_PREFIX_SPECS.map((spec) => {
          const isMatch = parsed.scope === "actions" && normalizedQuery === spec.token;
          return (
            <button
              key={spec.id}
              type="button"
              className="wb-command-prefix-chip"
              data-prefix={spec.token}
              data-active={isMatch ? "true" : undefined}
              tabIndex={-1}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => changeQuery(`> ${spec.token}`)}
            >
              {`> ${spec.token}`}
            </button>
          );
        })}
      </div>
      <div className="wb-segmented wb-command-scopes" role="radiogroup" aria-label={keys.scopeLabel}>
        {COMMAND_SCOPES.map((item) => (
          <button key={item} type="button" role="radio" className="wb-segment" aria-checked={scope === item} tabIndex={-1} data-scope={item}
            onMouseDown={(event) => event.preventDefault()} onClick={() => changeScope(item)}>
            {keys.scopes[item]}
          </button>
        ))}
        <span id="wb-command-scope-status" className="wb-visually-hidden" role="status">{keys.scopeShown(keys.scopes[scope])}</span>
      </div>
      <div className="wb-command-split">
        <div className="wb-command-results" id="wb-command-results" role="listbox" aria-label={text.commands}>
          {groups.map((group, groupIndex) => (
            <div key={group.label + groupIndex} role="group" aria-labelledby={`wb-command-group-${groupIndex}`} className="wb-command-group">
              <div className="wb-command-heading" id={`wb-command-group-${groupIndex}`} role="presentation">{group.label}</div>
              {group.items.map(({ entry, index }) => (
                <div
                  key={entry.id} id={`wb-command-${index}`} role="option" aria-selected={selectedIndex === index}
                  className="wb-command-option wb-selectable" onPointerMove={() => setActiveId(entry.id)}
                  onMouseDown={(event) => event.preventDefault()} onClick={() => choose(entry)}
                >
                  <span className="wb-command-icon" aria-hidden="true">{(() => { const Icon = entryIcon(entry); return <Icon size={16} strokeWidth={1.75} />; })()}</span>
                  <span><strong>{entry.label}</strong>{entry.detail ? <small>{entry.detail}</small> : null}</span>
                  {entry.shortcut ? <Keycaps chord={entry.shortcut} /> : null}
                </div>
              ))}
            </div>
          ))}
        </div>
        {selected ? (
          <aside className="wb-command-peek" aria-label={locale === "zh" ? "操作预览" : "Action preview"} data-testid="command-center-peek">
            {selected.group ? <span className="wb-command-peek-group">{selected.group}</span> : null}
            <p className="wb-command-peek-title">{selected.label}</p>
            <p className="wb-command-peek-detail">{peekDescription}</p>
            <div className="wb-command-peek-keys">
              <span>{locale === "zh" ? "按 Enter 执行" : "Enter to run"}</span>
              {selected.shortcut ? <Keycaps chord={selected.shortcut} /> : <Keycaps chord="Enter" />}
            </div>
          </aside>
        ) : null}
      </div>
      {entries.length ? <p className="wb-command-hint" aria-hidden="true"><KeyHints text={keys.commandHint} /></p> : null}
      {busy || !entries.length ? <p className="wb-empty" role="status">{busy && inScope("sessions") ? text.loadingSessions : text.noMatches}</p> : null}
    </WorkbenchDialog>
  );
}
