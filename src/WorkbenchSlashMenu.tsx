import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, RefObject } from "react";
import type { Locale } from "./types";
import {
  flattenSlashSections, preferredSlashIndex, SLASH_COPY, slashDraftAfter, slashQuery, slashSections,
  type SlashCommand,
} from "./slashCommands";
import "./workbenchSlash.css";

interface SlashMenuOptions {
  draft: string;
  commands: readonly SlashCommand[];
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  setDraft: (next: string) => void;
  disabled?: boolean;
}

/**
 * Composer-side state for the "/" menu. The textarea keeps focus the whole time;
 * the menu is announced through aria-activedescendant, so screen readers follow
 * the highlighted command while typing continues to filter it.
 */
export function useWorkbenchSlashMenu(options: SlashMenuOptions) {
  const id = useId().replace(/:/g, "") + "-slash";
  const [focused, setFocused] = useState(false);
  const [composing, setComposing] = useState(false);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [cursor, setCursor] = useState<{ query: string; index: number } | null>(null);
  // Escape dismisses the menu for the exact draft only: editing the draft (for example
  // deleting the "/" and typing it again) makes the menu available again.
  if (dismissed !== null && dismissed !== options.draft) setDismissed(null);
  const query = slashQuery(options.draft);
  const sections = useMemo(() => query === null ? [] : slashSections(options.commands, query), [options.commands, query]);
  const choices = useMemo(() => flattenSlashSections(sections), [sections]);
  const open = !options.disabled && focused && !composing && query !== null && dismissed !== options.draft;
  const selected = !choices.length ? -1
    : cursor && cursor.query === query ? Math.min(cursor.index, choices.length - 1)
      : preferredSlashIndex(choices, query ?? "");
  const latest = useRef(options);
  latest.current = options;

  function choose(index: number) {
    const command = choices[index];
    if (!command || !open) return false;
    const next = slashDraftAfter(command);
    setCursor(null);
    setDismissed(null);
    latest.current.setDraft(next);
    if (command.mode === "insert") {
      requestAnimationFrame(() => {
        const editor = latest.current.textareaRef.current;
        if (!editor || editor.value !== next) return;
        editor.focus({ preventScroll: true });
        editor.setSelectionRange(next.length, next.length);
      });
    } else {
      command.run?.();
    }
    return true;
  }

  function keyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (!open || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return false;
    const modified = event.ctrlKey || event.altKey || event.metaKey;
    if (event.key === "Escape" && !modified) {
      setDismissed(options.draft);
    } else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && !modified && choices.length) {
      const delta = event.key === "ArrowDown" ? 1 : -1;
      setCursor({ query: query ?? "", index: (selected + delta + choices.length) % choices.length });
    } else if ((event.key === "PageDown" || event.key === "PageUp") && !modified && choices.length) {
      const delta = event.key === "PageDown" ? 6 : -6;
      setCursor({ query: query ?? "", index: Math.max(0, Math.min(choices.length - 1, selected + delta)) });
    } else if ((event.key === "Enter" || event.key === "Tab") && !event.shiftKey && !modified) {
      const command = choices[selected];
      // A fully typed argument command ("/btw", "/plan") sends as typed on Enter; Tab or a click completes it.
      if (event.key === "Enter" && command?.mode === "insert" && options.draft.toLocaleLowerCase() === "/" + command.name.toLocaleLowerCase()) {
        setDismissed(options.draft);
        return false;
      }
      // Enter with no match falls through so an unknown "/text" still sends as typed.
      if (!choose(selected)) return false;
    } else {
      return false;
    }
    event.preventDefault();
    event.stopPropagation();
    return true;
  }

  const activeId = open && selected >= 0 ? id + "-" + choices[selected].id : undefined;
  const aria = {
    "aria-autocomplete": "list" as const,
    "aria-haspopup": "listbox" as const,
    "aria-expanded": open,
    "aria-controls": open ? id : undefined,
    "aria-activedescendant": activeId,
  };
  return {
    id, open, sections, choices, selected, aria, keyDown, choose,
    hover(index: number) { if (index !== selected) setCursor({ query: query ?? "", index }); },
    focus() { setFocused(true); },
    blur() { setFocused(false); },
    compositionStart() { setComposing(true); },
    compositionEnd() { setComposing(false); },
  };
}

export type WorkbenchSlashController = ReturnType<typeof useWorkbenchSlashMenu>;

export function WorkbenchSlashMenu({ controller, locale }: { controller: WorkbenchSlashController; locale: Locale }) {
  const copy = SLASH_COPY[locale];
  const active = useRef<HTMLDivElement>(null);
  useEffect(() => { active.current?.scrollIntoView({ block: "nearest" }); }, [controller.selected, controller.open]);
  if (!controller.open) return null;
  let index = -1;
  return <aside className="wb-slash-menu" aria-label={copy.menu}>
    <div role="listbox" id={controller.id} aria-label={copy.menu} className="wb-slash-options">
      {controller.sections.map((section) => {
        const headingId = controller.id + "-" + section.group;
        return <div role="group" aria-labelledby={headingId} key={section.group} className="wb-slash-group">
          <div className="wb-slash-heading" id={headingId} role="presentation">{copy.groups[section.group]}</div>
          {section.commands.map((command) => {
            index += 1;
            const position = index;
            const selected = controller.selected === position;
            return <div key={command.id} id={controller.id + "-" + command.id} role="option" aria-selected={selected}
              ref={selected ? active : undefined} className="wb-slash-option"
              onPointerDown={(event) => event.preventDefault()}
              onPointerMove={() => controller.hover(position)}
              onClick={() => controller.choose(position)}>
              <code>/{command.name}{command.argumentHint ? <span> {command.argumentHint}</span> : null}</code>
              <span className="wb-slash-description">{command.description}</span>
              {command.source ? <small>{copy.sources[command.source] ?? command.source}</small> : null}
            </div>;
          })}
        </div>;
      })}
    </div>
    {!controller.choices.length ? <p role="status">{copy.empty}</p> : <p className="wb-slash-hint" aria-hidden="true">{copy.hint}</p>}
  </aside>;
}
