import { useState } from "react";
import { Search, X } from "lucide-react";
import { WorkbenchDialog, WorkbenchIconButton } from "./WorkbenchControls";
import type { WorkbenchText } from "./workbenchCopy";
import { matchesWorkbenchQuery } from "./workbenchState";

export interface WorkbenchCommand {
  id: string;
  label: string;
  /** Heading the entry is listed under; actions default to the command group, results to sessions. */
  group?: string;
  detail?: string;
  shortcut?: string;
  action: () => void;
}

export function WorkbenchCommandCenter({
  text, actions, results, query, busy, onQuery, close,
}: {
  text: WorkbenchText;
  actions: WorkbenchCommand[];
  results: WorkbenchCommand[];
  query: string;
  busy: boolean;
  onQuery: (query: string) => void;
  close: () => void;
}) {
  const [activeId, setActiveId] = useState("");
  const matchingActions = actions.filter((action) => matchesWorkbenchQuery(query, action.label, action.detail ?? ""))
    .map((action) => ({ ...action, group: action.group ?? text.commandActions }));
  const entries = [...matchingActions, ...results.map((result) => ({ ...result, group: result.group ?? text.navigation }))];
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
          aria-activedescendant={selected ? `wb-command-${selectedIndex}` : undefined}
          aria-label={text.find}
          placeholder={text.find}
          value={query}
          onChange={(event) => { setActiveId(""); onQuery(event.currentTarget.value); }}
          onKeyDown={(event) => {
            if (!entries.length || event.nativeEvent.isComposing) return;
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
        <WorkbenchIconButton label={text.cancel} onClick={close}><X size={17} /></WorkbenchIconButton>
      </div>
      <div className="wb-command-results" id="wb-command-results" role="listbox" aria-label={text.commands}>
        {groups.map((group, groupIndex) => (
          <div key={group.label + groupIndex} role="group" aria-labelledby={`wb-command-group-${groupIndex}`} className="wb-command-group">
            <div className="wb-command-heading" id={`wb-command-group-${groupIndex}`} role="presentation">{group.label}</div>
            {group.items.map(({ entry, index }) => (
              <div
                key={entry.id} id={`wb-command-${index}`} role="option" aria-selected={selectedIndex === index}
                className="wb-command-option" onPointerMove={() => setActiveId(entry.id)}
                onMouseDown={(event) => event.preventDefault()} onClick={() => choose(entry)}
              >
                <span><strong>{entry.label}</strong>{entry.detail ? <small>{entry.detail}</small> : null}</span>
                {entry.shortcut ? <kbd>{entry.shortcut}</kbd> : null}
              </div>
            ))}
          </div>
        ))}
      </div>
      {entries.length ? <p className="wb-command-hint" aria-hidden="true">{text.commandHint}</p> : null}
      {busy || !entries.length ? <p className="wb-empty" role="status">{busy ? text.loadingSessions : text.noMatches}</p> : null}
    </WorkbenchDialog>
  );
}
