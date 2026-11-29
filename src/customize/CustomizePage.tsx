import type { ReactNode } from "react";
import type { Locale, PiCommandInfo } from "../types";

/**
 * Customize (spec §6.1): plugins, skills, MCP, rules and commands. This is the shell's working stub; the
 * plugin executor owns the full page. The shell passes the configuration panels that used to be inspector
 * tabs as `panels`.
 */
export type CustomizeTab = "plugins" | "skills" | "mcp" | "rules" | "commands";

const TABS: CustomizeTab[] = ["plugins", "skills", "mcp", "rules", "commands"];
const LABELS: Record<Locale, Record<CustomizeTab, string>> = {
  zh: { plugins: "插件", skills: "技能", mcp: "MCP", rules: "规则", commands: "命令" },
  en: { plugins: "Plugins", skills: "Skills", mcp: "MCP", rules: "Rules", commands: "Commands" },
};
const COPY = {
  zh: { title: "自定义", description: "插件、技能、MCP 服务器、规则与命令。", plugins: "插件管理器稍后在这里打开。", empty: "当前会话没有可用内容。" },
  en: { title: "Customize", description: "Plugins, skills, MCP servers, rules and commands.", plugins: "The plugin manager opens here.", empty: "Nothing is available in this session." },
};

export default function CustomizePage(props: {
  locale: Locale;
  tab: CustomizeTab;
  onTab: (tab: CustomizeTab) => void;
  panels: Partial<Record<"skills" | "mcp" | "rules" | "commands", ReactNode>>;
  /** Slash commands from Pi prompt templates and plugins (the full page lists them). */
  commands?: readonly PiCommandInfo[];
  /** Puts text in the composer and leaves Customize. */
  onInsert?: (text: string) => void;
}) {
  const { locale, tab, onTab, panels, commands = [], onInsert } = props;
  const copy = COPY[locale];
  const labels = LABELS[locale];
  return <div className="shell-page customize-page">
    <header className="shell-page-header">
      <div>
        <h1>{copy.title}</h1>
        <p>{copy.description}</p>
      </div>
    </header>
    <div className="shell-tabs" role="tablist" aria-label={copy.title}>
      {TABS.map((item) => <button key={item} type="button" role="tab" id={`customize-tab-${item}`} aria-selected={tab === item}
        aria-controls={`customize-panel-${item}`} tabIndex={tab === item ? 0 : -1} onClick={() => onTab(item)}
        onKeyDown={(event) => {
          const index = TABS.indexOf(item);
          const next = event.key === "ArrowRight" ? TABS[(index + 1) % TABS.length] : event.key === "ArrowLeft" ? TABS[(index + TABS.length - 1) % TABS.length] : undefined;
          if (!next) return;
          event.preventDefault();
          onTab(next);
          document.getElementById(`customize-tab-${next}`)?.focus();
        }}>{labels[item]}</button>)}
    </div>
    {TABS.map((item) => <section key={item} role="tabpanel" id={`customize-panel-${item}`} aria-labelledby={`customize-tab-${item}`}
      className="customize-panel" hidden={tab !== item}>
      {item === "plugins" ? <p className="shell-page-empty">{copy.plugins}</p>
        : item === "commands" && !panels.commands && commands.length ? <ul className="customize-commands">
          {commands.map((command) => <li key={command.name}><button type="button" onClick={() => onInsert?.(`/${command.name} `)}>
            <code>/{command.name}</code>{command.description ? <span>{command.description}</span> : null}</button></li>)}
        </ul>
        : panels[item] ?? <p className="shell-page-empty">{copy.empty}</p>}
    </section>)}
  </div>;
}
