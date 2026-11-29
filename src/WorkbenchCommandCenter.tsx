import { useEffect, useState } from "react";
import { Keycaps } from "./design/Keycaps.tsx";
import { KeyHints } from "./design/KeyHints.tsx";
import { AppWindow, Archive, Bell, Boxes, CheckCheck, Clock, Cpu, FileText, Gauge, GitBranch, GitCompare, GitFork, GitPullRequest, Globe, Keyboard,
  Languages, Maximize2, MessageCircleQuestion, MessageSquare, MessagesSquare, PanelLeft, PanelRight, PenLine, Puzzle, Radar, RotateCcw, ScanSearch,
  ScrollText, Search, Settings, Settings2, Shapes, ShieldCheck, Shrink, SlidersHorizontal, Slash, Sparkles, Square, SquarePen, SquareTerminal, SunMoon,
  Rows3, Undo2, Workflow, type LucideIcon } from "lucide-react";
import { WorkbenchDialog } from "./WorkbenchControls";
import { copyOf, PAGE_COPY, searchSettings } from "./settings/catalog.ts";
import type { WorkbenchText } from "./workbenchCopy";
import { matchesWorkbenchQuery } from "./workbenchState";
import type { Locale } from "./types";
import { keyboardCopy } from "./keyboard/keyboardCopy.ts";
import { COMMAND_SCOPES, nextCommandScope, parseCommandQuery, type CommandScope } from "./keyboard/commandScopes.ts";
import "./keyboard/keyboard.css";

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

/** One 16 px icon per entry, by kind: the action's own icon, a chat bubble for sessions, a file or gear for results, a slash for commands. */
const ACTION_ICONS: Record<string, LucideIcon> = {
  composer: PenLine, "new-session": SquarePen, "new-managed": GitFork, "new-window": AppWindow, settings: Settings, "settings-appearance": SunMoon,
  "settings-keyboard": Keyboard, language: Languages, locale: Languages, model: Cpu, plugins: Puzzle, customize: Puzzle, navigation: PanelLeft,
  inspector: PanelRight, worktrees: GitFork, files: FileText, documents: FileText, changes: GitCompare, "code-review": ScanSearch, index: Search,
  rules: ScrollText, skills: Sparkles, ecosystem: Boxes, archives: Archive, rewind: Undo2, browser: Globe, "browser-verification": ShieldCheck, web: Globe,
  operator: MessageCircleQuestion, artifacts: Shapes, publish: GitPullRequest, "side-chat": MessagesSquare, terminal: SquareTerminal, maximize: Maximize2,
  "restore-pane": RotateCcw, view: Radar, automation: Clock, workflows: Workflow, fork: GitBranch, compact: Shrink, "attention-next": Bell,
  "attention-read": CheckCheck, usage: Gauge, theme: SunMoon, density: Rows3, stop: Square, shortcuts: Keyboard,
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
  const entries = [...matchingActions.filter((entry) => entry.scope !== "worktrees"), ...matchingResults,
    ...extras.filter((entry) => entry.scope !== "worktrees"), ...fileEntries, ...settingEntries, ...matching.filter((entry) => entry.scope === "worktrees")
      .map((entry) => ({ ...entry, group: entry.group ?? text.commandActions }))];
  const groups: { label: string; items: { entry: WorkbenchCommand; index: number }[] }[] = [];
  entries.forEach((entry, index) => {
    const label = entry.group ?? "";
    const last = groups[groups.length - 1];
    if (last?.label === label) last.items.push({ entry, index });
    else groups.push({ label, items: [{ entry, index }] });
  });
  const selectedIndex = Math.max(0, entries.findIndex((entry) => entry.id === activeId));
  const selected = entries[selectedIndex];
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
    <WorkbenchDialog label={text.commands} close={close} className="wb-command-center">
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
          placeholder={text.find}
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
      <div className="wb-segmented wb-command-scopes" role="radiogroup" aria-label={keys.scopeLabel}>
        {COMMAND_SCOPES.map((item) => (
          <button key={item} type="button" role="radio" className="wb-segment" aria-checked={scope === item} tabIndex={-1} data-scope={item}
            onMouseDown={(event) => event.preventDefault()} onClick={() => changeScope(item)}>
            {keys.scopes[item]}
          </button>
        ))}
        <span id="wb-command-scope-status" className="wb-visually-hidden" role="status">{keys.scopeShown(keys.scopes[scope])}</span>
      </div>
      <div className="wb-command-results" id="wb-command-results" role="listbox" aria-label={text.commands}>
        {groups.map((group, groupIndex) => (
          <div key={group.label + groupIndex} role="group" className="wb-command-group"
            {...(scope === "all" ? { "aria-labelledby": `wb-command-group-${groupIndex}` } : { "aria-label": group.label })}>
            {scope === "all" ? <div className="wb-command-heading" id={`wb-command-group-${groupIndex}`} role="presentation">{group.label}</div> : null}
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
      {entries.length ? <p className="wb-command-hint" aria-hidden="true"><KeyHints text={keys.commandHint} /></p> : null}
      {busy || !entries.length ? <p className="wb-empty" role="status">{busy && inScope("sessions") ? text.loadingSessions : text.noMatches}</p> : null}
    </WorkbenchDialog>
  );
}
