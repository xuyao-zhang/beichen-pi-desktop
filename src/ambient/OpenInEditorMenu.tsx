import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Code2, ExternalLink, FolderOpen } from "lucide-react";
import type { Locale } from "../types.ts";
import { ambientCopy } from "./ambientCopy";
import "./ambient.css";

export interface OpenInEditorMenuProps {
  locale: Locale;
  path?: string;
  line?: number;
  column?: number;
}

const LAST_EDITOR_KEY = "beichen.ambient.lastEditor";

function readLastEditor(): string {
  try {
    return window.localStorage.getItem(LAST_EDITOR_KEY) || "";
  } catch {
    return "";
  }
}

function saveLastEditor(id: string) {
  try {
    window.localStorage.setItem(LAST_EDITOR_KEY, id);
  } catch {
    // Ignore storage quota / private mode failures.
  }
}

export default function OpenInEditorMenu({ locale, path, line, column }: OpenInEditorMenuProps) {
  const api = window.beichen?.ambient;
  const copy = ambientCopy(locale).openInEditor;
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [editors, setEditors] = useState<ExternalEditorInfo[] | null>(null);
  const [preferred, setPreferred] = useState<string>(() => readLastEditor());
  const [error, setError] = useState("");
  const anchorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open || !api?.editors) return;
    let active = true;
    setLoading(true);
    setError("");
    void api.editors().then(
      (list) => {
        if (active) {
          setEditors(Array.isArray(list) ? list : []);
          setLoading(false);
        }
      },
      () => {
        if (active) {
          setEditors([]);
          setLoading(false);
        }
      },
    );
    return () => { active = false; };
  }, [api, open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!anchorRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  if (!api || !path) return null;

  const launch = async (editor: ExternalEditorInfo) => {
    if (!editor.available || !api.openInEditor) return;
    setError("");
    try {
      const result = await api.openInEditor({
        editorId: editor.id,
        path,
        ...(line !== undefined ? { line } : {}),
        ...(column !== undefined ? { column } : {}),
      });
      if (result?.ok) {
        setPreferred(editor.id);
        saveLastEditor(editor.id);
        setOpen(false);
      } else {
        setError(result?.error || copy.failed);
      }
    } catch {
      setError(copy.failed);
    }
  };

  const labelFor = (editor: ExternalEditorInfo) => (editor.id === "explorer" ? copy.explorer : editor.name);
  const sortedEditors = editors
    ? [...editors].sort((a, b) => Number(b.available) - Number(a.available) || Number(b.id === preferred) - Number(a.id === preferred))
    : [];

  return (
    <div ref={anchorRef} className="amb-editor-anchor" data-testid="open-in-editor-menu">
      <button
        type="button"
        className="amb-editor-trigger"
        aria-label={copy.button}
        title={line ? `${copy.button} (${copy.lineSuffix(line, column)})` : copy.button}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <Code2 size={14} strokeWidth={1.75} aria-hidden="true" />
        <ChevronDown size={12} strokeWidth={1.75} aria-hidden="true" />
      </button>
      {open ? (
        <div
          className="wb-menu amb-editor-menu"
          role="menu"
          aria-label={copy.menuLabel}
          onKeyDown={(event) => {
            if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
            const items = [...(anchorRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [])];
            if (!items.length) return;
            event.preventDefault();
            const current = items.indexOf(document.activeElement as HTMLButtonElement);
            const delta = event.key === "ArrowDown" ? 1 : -1;
            items[(current + delta + items.length) % items.length]?.focus();
          }}
        >
          <div className="wb-menu-heading">{copy.menuLabel}</div>
          {loading && !editors ? (
            <div className="wb-menu-heading">{copy.loading}</div>
          ) : sortedEditors.length ? (
            sortedEditors.map((editor) => (
              <button
                key={editor.id}
                type="button"
                role="menuitem"
                className="wb-menu-item"
                disabled={!editor.available}
                data-editor-id={editor.id}
                onClick={() => void launch(editor)}
              >
                <span className="wb-menu-icon" aria-hidden="true">
                  {editor.id === "explorer" ? <FolderOpen size={15} strokeWidth={1.75} /> : <ExternalLink size={15} strokeWidth={1.75} />}
                </span>
                <span className="wb-menu-label">
                  <span>{labelFor(editor)}</span>
                  {!editor.available ? <small>{copy.unavailable}</small> : null}
                </span>
                {editor.available && editor.id === preferred ? <Check size={14} strokeWidth={1.75} aria-hidden="true" /> : null}
              </button>
            ))
          ) : (
            <div className="wb-menu-heading">{copy.noEditors}</div>
          )}
          {error ? <p className="amb-editor-error" role="alert">{error}</p> : null}
        </div>
      ) : null}
    </div>
  );
}
