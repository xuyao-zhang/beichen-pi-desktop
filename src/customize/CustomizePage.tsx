import { useEffect, useId, useMemo, useState, type KeyboardEvent, type ReactNode } from "react";
import { ChevronRight, FileText, Puzzle, Search, Slash, Sparkles } from "lucide-react";
import type { Locale, PiCommandInfo } from "../types.ts";
import PluginManager from "../plugins/PluginManager.tsx";
import { usePluginSnapshotState } from "../plugins/usePlugins.ts";
import { expandPluginCommand } from "../plugins/pluginCommands.ts";
import { EmptyState } from "../design/EmptyState.tsx";
import "./customize.css";

/** "rules" is the earlier name of the Instructions tab and is still accepted. */
export type CustomizeTab = "plugins" | "agents" | "skills" | "mcp" | "instructions" | "commands" | "memory" | "rules";
type CanonicalTab = Exclude<CustomizeTab, "rules">;
type PanelKey = "agents" | "skills" | "mcp" | "rules" | "instructions" | "commands" | "memory";

const TABS: CanonicalTab[] = ["plugins", "agents", "skills", "mcp", "instructions", "memory", "commands"];
const COPY = {
  zh: {
    title: "自定义", description: "插件、智能体、技能、MCP 服务器、规则、记忆和命令。",
    tabs: { plugins: "插件", agents: "智能体", skills: "技能", mcp: "MCP", instructions: "规则", memory: "记忆", commands: "命令" } satisfies Record<CanonicalTab, string>,
    unavailable: "这一项在当前窗口中不可用。", loading: "正在加载…",
    commandsTitle: "斜杠命令", commandsDescription: "在输入框中输入 / 使用。插件命令只会插入输入框，不会自动发送。",
    search: "搜索命令", insert: "插入", noCommands: "没有符合条件的命令。", noCommandsHelp: "换个关键词试试。", diagnostics: "诊断命令",
    sources: { plugin: "插件", prompt: "提示模板", skill: "技能", extension: "扩展" } as Record<string, string>,
  },
  en: {
    title: "Customize", description: "Plugins, agents, skills, MCP servers, instructions, memory and commands.",
    tabs: { plugins: "Plugins", agents: "Agents", skills: "Skills", mcp: "MCP", instructions: "Instructions", memory: "Memory", commands: "Commands" } satisfies Record<CanonicalTab, string>,
    unavailable: "This is not available in this window.", loading: "Loading…",
    commandsTitle: "Slash commands", commandsDescription: "Type / in the composer to use them. Plugin commands only insert text; they never send on their own.",
    search: "Search commands", insert: "Insert", noCommands: "No commands match.", noCommandsHelp: "Try another word.", diagnostics: "Diagnostic commands",
    sources: { plugin: "Plugin", prompt: "Prompt template", skill: "Skill", extension: "Extension" } as Record<string, string>,
  },
};

interface CommandRow { key: string; name: string; description: string; source: string; text: string; diagnostic: boolean }

/** Internal status commands of the host's own Pi extensions; useful for support, noise for everyone else. */
const isDiagnostic = (command: PiCommandInfo) => command.source === "extension" && /^beichen-/.test(command.name);

/**
 * Customize (docs/REDESIGN_SPEC.md §6.1): the main-area page for configuration that is not a preference —
 * plugins, skills, MCP servers, agent instructions and commands.
 */
export default function CustomizePage(props: {
  locale: Locale;
  tab: CustomizeTab;
  onTab: (tab: CustomizeTab) => void;
  panels: Partial<Record<PanelKey, ReactNode>>;
  /** Pi prompt templates, skills and extension commands of this window (the existing commands list). */
  commands?: readonly PiCommandInfo[];
  /** Puts text into the composer (and usually closes Customize). */
  onInsert?: (text: string) => void;
  /** Counts shown next to the tab labels, when known. */
  counts?: Partial<Record<CanonicalTab, number>>;
}) {
  const copy = COPY[props.locale];
  const active: CanonicalTab = props.tab === "rules" ? "instructions" : props.tab;
  const id = useId().replace(/:/g, "");
  const { snapshot, loaded: pluginsLoaded } = usePluginSnapshotState();
  const [actionsSlot, setActionsSlot] = useState<HTMLDivElement | null>(null);
  const panelFor = (tab: CanonicalTab): ReactNode => tab === "instructions" ? props.panels.instructions ?? props.panels.rules : props.panels[tab as PanelKey];
  const rows = useMemo<CommandRow[]>(() => [
    ...snapshot.commands.map((command) => ({ key: "plugin:" + command.name, name: command.name, description: command.description || command.title,
      source: "plugin", text: expandPluginCommand(command.body), diagnostic: false })),
    ...(props.commands ?? []).map((command) => ({ key: command.source + ":" + command.name, name: command.name, description: command.description || "",
      source: command.source, text: `/${command.name} `, diagnostic: isDiagnostic(command) })),
  ], [snapshot.commands, props.commands]);
  // A panel that is registered but not mounted yet (its tab was never opened) is null, so presence of the key decides.
  const counted = usePanelCounts("skills" in props.panels, "mcp" in props.panels, "instructions" in props.panels || "rules" in props.panels);
  const counts: Partial<Record<CanonicalTab, number>> = {
    ...props.counts,
    ...counted,
    plugins: pluginsLoaded ? (snapshot.plugins.length || undefined) : undefined,
    commands: pluginsLoaded ? (rows.filter((row) => !row.diagnostic).length || undefined) : undefined,
  };

  function onTabKey(event: KeyboardEvent<HTMLButtonElement>) {
    const index = TABS.indexOf(active);
    const next = event.key === "ArrowRight" ? TABS[(index + 1) % TABS.length] : event.key === "ArrowLeft" ? TABS[(index - 1 + TABS.length) % TABS.length]
      : event.key === "Home" ? TABS[0] : event.key === "End" ? TABS[TABS.length - 1] : undefined;
    if (!next) return;
    event.preventDefault();
    props.onTab(next);
    requestAnimationFrame(() => document.getElementById(`${id}-tab-${next}`)?.focus());
  }

  return (
    <div className="cz-page">
      <header className="cz-header">
        <div>
          <h1>{copy.title}</h1>
          <p>{copy.description}</p>
        </div>
        {/* Page actions of the active tab (the plugin manager puts Install from folder… here). */}
        <div className="cz-actions" ref={setActionsSlot} />
      </header>
      <div className="wb-tabs cz-tabs" role="tablist" aria-label={copy.title}>
        {TABS.map((tab) => (
          <button key={tab} id={`${id}-tab-${tab}`} type="button" role="tab" aria-selected={tab === active} aria-controls={`${id}-panel`}
            tabIndex={tab === active ? 0 : -1} className="wb-tab" onClick={() => props.onTab(tab)} onKeyDown={onTabKey}>
            {copy.tabs[tab]}
            {counts[tab] ? <small>{counts[tab]}</small> : null}
          </button>
        ))}
      </div>
      <div className="cz-panel" id={`${id}-panel`} role="tabpanel" aria-labelledby={`${id}-tab-${active}`} data-customize-tab={active}>
        {active === "plugins" ? <PluginManager locale={props.locale} actionsSlot={actionsSlot} />
          : active === "commands" ? <CommandList rows={rows} copy={copy} onInsert={props.onInsert} />
            : panelFor(active) ?? <EmptyState icon={<Puzzle size={16} strokeWidth={1.75} />} title={copy.unavailable} />}
      </div>
    </div>
  );
}

type CountApis = { skills?: { view(): Promise<{ skills: unknown[] }> }; ecosystem?: { catalog(): Promise<unknown[]> };
  rules?: { inspect(): Promise<{ sources: unknown[] }> } };

/** Item counts for the Skills, MCP and Instructions tabs, read from the same host APIs their panels use. */
function usePanelCounts(skills: boolean, mcp: boolean, instructions: boolean) {
  const [counts, setCounts] = useState<Partial<Record<CanonicalTab, number>>>({});
  useEffect(() => {
    const apis = (window as unknown as { beichen?: CountApis }).beichen ?? {};
    let live = true;
    const take = (tab: CanonicalTab, read: (() => Promise<number>) | undefined) => {
      if (!read) return;
      void read().then((count) => { if (live) setCounts((current) => ({ ...current, [tab]: count || undefined })); }, () => undefined);
    };
    take("skills", skills && apis.skills ? () => apis.skills!.view().then((view) => view.skills.length) : undefined);
    take("mcp", mcp && apis.ecosystem ? () => apis.ecosystem!.catalog().then((servers) => servers.length) : undefined);
    take("instructions", instructions && apis.rules ? () => apis.rules!.inspect().then((view) => view.sources.length) : undefined);
    return () => { live = false; };
  }, [skills, mcp, instructions]);
  return counts;
}

function CommandList({ rows, copy, onInsert }: { rows: CommandRow[]; copy: (typeof COPY)["en"]; onInsert?: (text: string) => void }) {
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const matches = rows.filter((row) => !needle || row.name.toLowerCase().includes(needle) || row.description.toLowerCase().includes(needle));
  const visible = matches.filter((row) => !row.diagnostic);
  const diagnostics = matches.filter((row) => row.diagnostic);
  const row = (item: CommandRow) => {
    const Icon = item.source === "plugin" ? Puzzle : item.source === "skill" ? Sparkles : item.source === "prompt" ? FileText : Slash;
    return (
      <li key={item.key} className="cz-command" data-command={item.name}>
        <Icon size={16} strokeWidth={1.75} aria-hidden="true" className="cz-command-icon" />
        <span className="cz-command-text">
          <span className="cz-command-name"><code>/{item.name}</code><span className="wb-badge">{copy.sources[item.source] ?? item.source}</span></span>
          {item.description ? <span className="cz-command-description">{item.description}</span> : null}
        </span>
        {onInsert ? <button type="button" className="wb-btn" aria-label={`${copy.insert} /${item.name}`} onClick={() => onInsert(item.text)}>{copy.insert}</button> : null}
      </li>
    );
  };
  return (
    <section className="cz-commands" aria-label={copy.commandsTitle}>
      <div className="cz-section-head">
        <div>
          <h2>{copy.commandsTitle}</h2>
          <p>{copy.commandsDescription}</p>
        </div>
        <label className="cz-search">
          <Search size={14} aria-hidden="true" />
          <input type="search" value={query} placeholder={copy.search} aria-label={copy.search} onChange={(event) => setQuery(event.target.value)} />
        </label>
      </div>
      {visible.length ? <ul className="cz-command-list">{visible.map(row)}</ul> : <EmptyState icon={<Slash size={16} strokeWidth={1.75} />} title={copy.noCommands} help={copy.noCommandsHelp} />}
      {diagnostics.length ? (
        <details className="cz-diagnostics">
          <summary><ChevronRight size={12} aria-hidden="true" />{copy.diagnostics} ({diagnostics.length})</summary>
          <ul className="cz-command-list">{diagnostics.map(row)}</ul>
        </details>
      ) : null}
    </section>
  );
}
