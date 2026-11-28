import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { Columns2, Maximize2, Minimize2, PanelLeft, PanelRight, Search, X } from "lucide-react";
import type { WorkbenchText } from "./workbenchCopy";
import {
  clampPaneWidth,
  matchesWorkbenchQuery,
  PANEL_BOUNDS,
  parseWorkbenchLayout,
  workbenchLayoutKey,
  type WidthPane,
  type WorkbenchLayout,
  type WorkbenchView,
} from "./workbenchState";

function loadLayout(key: string) {
  try {
    return parseWorkbenchLayout(window.localStorage.getItem(key));
  } catch {
    return parseWorkbenchLayout(null);
  }
}

export function useWorkbenchLayout(workspace: string) {
  const key = workbenchLayoutKey(workspace);
  const [state, setState] = useState(() => ({ key, layout: loadLayout(key) }));
  useEffect(() => {
    setState((current) => current.key === key ? current : { key, layout: loadLayout(key) });
  }, [key]);
  useEffect(() => {
    if (state.key !== key) return;
    try {
      window.localStorage.setItem(key, JSON.stringify(state.layout));
    } catch {
      // Keep resizing usable if the browser profile cannot persist preferences.
    }
  }, [key, state]);
  const update = useCallback((change: (layout: WorkbenchLayout) => WorkbenchLayout) => {
    setState((current) => ({ key, layout: change(current.key === key ? current.layout : loadLayout(key)) }));
  }, [key]);
  return [state.key === key ? state.layout : loadLayout(key), update] as const;
}

export function WorkbenchIconButton({
  label, children, onClick, pressed,
}: {
  label: string;
  children: ReactNode;
  onClick: () => void;
  pressed?: boolean;
}) {
  return (
    <button type="button" className="wb-icon-button" aria-label={label} title={label} aria-pressed={pressed} onClick={onClick}>
      {children}
    </button>
  );
}

export function WorkbenchHeader({
  text, view, missionAvailable, workflowLabel, automationLabel, navigation, inspector, compact, primaryKey, canSwitchSurface, onView, onChat,
  onNavigation, onInspector, onDensity, onCommands,
}: {
  text: WorkbenchText;
  view: WorkbenchView;
  missionAvailable: boolean;
  workflowLabel?: string;
  automationLabel?: string;
  navigation: boolean;
  inspector: boolean;
  compact: boolean;
  primaryKey: string;
  canSwitchSurface: boolean;
  onView: (view: WorkbenchView) => void;
  onChat: () => void;
  onNavigation: () => void;
  onInspector: () => void;
  onDensity: () => void;
  onCommands: () => void;
}) {
  return (
    <header className="wb-header">
      <div className="wb-header-group">
        <WorkbenchIconButton label={navigation ? text.hideNavigation : text.showNavigation} onClick={onNavigation} pressed={navigation}>
          <PanelLeft size={17} />
        </WorkbenchIconButton>
        <div className="wb-view-switch" aria-label={text.workbench}>
          <button type="button" aria-pressed={view === "code"} onClick={() => onView("code")}>{text.code}</button>
          {missionAvailable ? (
            <button type="button" aria-pressed={view === "mission"} onClick={() => onView("mission")}>{text.mission}</button>
          ) : null}
          {workflowLabel ? <button type="button" aria-pressed={view === "workflow"} onClick={() => onView("workflow")}>{workflowLabel}</button> : null}
          {automationLabel ? <button type="button" aria-pressed={view === "automation"} onClick={() => onView("automation")}>
            {automationLabel}
          </button> : null}
          <button type="button" disabled={!canSwitchSurface} onClick={onChat}>{text.chat}</button>
        </div>
      </div>
      <div className="wb-header-group">
        <button type="button" className="wb-command-trigger" onClick={onCommands}>
          <Search size={14} /><span>{text.commands}</span><kbd>{primaryKey} K</kbd>
        </button>
        {view === "code" ? (
          <>
            <WorkbenchIconButton label={compact ? text.comfortable : text.compact} onClick={onDensity} pressed={compact}>
              <Columns2 size={16} />
            </WorkbenchIconButton>
            <WorkbenchIconButton label={inspector ? text.hideInspector : text.showInspector} onClick={onInspector} pressed={inspector}>
              <PanelRight size={17} />
            </WorkbenchIconButton>
          </>
        ) : null}
      </div>
    </header>
  );
}

export function PaneWindowControls({
  text, maximized, onMaximize, onClose,
}: {
  text: WorkbenchText;
  maximized: boolean;
  onMaximize: () => void;
  onClose?: () => void;
}) {
  return (
    <div className="wb-pane-controls">
      <WorkbenchIconButton label={maximized ? text.restore : text.expand} onClick={onMaximize}>
        {maximized ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
      </WorkbenchIconButton>
      {onClose ? (
        <WorkbenchIconButton label={text.hideInspector} onClick={onClose}><X size={16} /></WorkbenchIconButton>
      ) : null}
    </div>
  );
}

export function WorkbenchSeparator({
  pane, width, direction = 1, label, controls, onChange,
}: {
  pane: WidthPane;
  width: number;
  direction?: 1 | -1;
  label: string;
  controls: string;
  onChange: (width: number) => void;
}) {
  const drag = useRef<{ x: number; width: number; root: HTMLElement; next: number } | null>(null);
  const { min, max } = PANEL_BOUNDS[pane];
  const cssProperty = `--wb-${pane}-drag-width`;
  const stop = (commit: boolean) => {
    if (!drag.current) return;
    const { root, next } = drag.current;
    drag.current = null;
    if (commit) onChange(next);
    root.style.removeProperty(cssProperty);
  };
  useEffect(() => () => {
    drag.current?.root.style.removeProperty(cssProperty);
  }, [cssProperty]);
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current) return;
    current.next = clampPaneWidth(pane, current.width + direction * (event.clientX - current.x));
    current.root.style.setProperty(cssProperty, `${current.next}px`);
  };
  return (
    <div
      className="wb-separator"
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-controls={controls}
      aria-orientation="vertical"
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={width}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        const root = event.currentTarget.closest<HTMLElement>(".wb-body");
        const panel = document.getElementById(controls);
        if (!root || !panel) return;
        const actualWidth = panel.getBoundingClientRect().width;
        drag.current = { x: event.clientX, width: actualWidth, next: actualWidth, root };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={move}
      onPointerUp={(event) => { move(event); stop(true); }}
      onPointerCancel={() => stop(false)}
      onLostPointerCapture={() => stop(false)}
      onKeyDown={(event) => {
        const increment = event.shiftKey ? 40 : 12;
        const next = event.key === "ArrowLeft" ? width - increment * direction
          : event.key === "ArrowRight" ? width + increment * direction
            : event.key === "Home" ? min : event.key === "End" ? max : undefined;
        if (next === undefined) return;
        event.preventDefault();
        onChange(clampPaneWidth(pane, next));
      }}
    />
  );
}

export function WorkbenchDialog({ children, label, close, className = "" }: {
  children: ReactNode; label: string; close: () => void; className?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    const previous = document.activeElement;
    // Text fields keep their caret: Chromium resets it when the closing dialog hands focus back.
    const field = previous instanceof HTMLTextAreaElement || previous instanceof HTMLInputElement ? previous : null;
    const caret = field && typeof field.selectionStart === "number"
      ? [field.selectionStart, field.selectionEnd ?? field.selectionStart, field.selectionDirection ?? "none"] as const : null;
    dialog?.showModal();
    return () => {
      dialog?.close();
      if (!(previous instanceof HTMLElement) || !previous.isConnected) return;
      if (document.activeElement === document.body) previous.focus({ preventScroll: true });
      if (field && caret && document.activeElement === field && field.value.length >= caret[1]) {
        field.setSelectionRange(caret[0], caret[1], caret[2]);
      }
    };
  }, []);
  return (
    <dialog ref={ref} aria-label={label} className={`wb-modal ${className}`}
      onCancel={(event) => { event.preventDefault(); close(); }}
      onClick={(event) => { if (event.target === event.currentTarget) close(); }}
    >
      <div className="wb-modal-body">{children}</div>
    </dialog>
  );
}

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
