import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowUp, FileText, Folder, RefreshCw, TriangleAlert } from "lucide-react";
import { WorkbenchDialog, WorkbenchIconButton } from "./WorkbenchControls";
import { workbenchLayoutKey } from "./workbenchState";
import type { ReviewCopy } from "./reviewCopy";
import type { WorkspaceFileList, WorkspaceTextFile } from "./reviewTypes";
import type { SourceLink } from "../electron/artifacts/contracts";
import { ambientCopy } from "./ambient/ambientCopy";
import {
  computeLineDiff,
  hasExternalFileConflict,
  isFileConflictError,
  normalizeLineEndings,
  toSideBySideRows,
} from "./ambient/fileConflictDiff";
import "./ambient/ambient.css";
import "./welcome/surfaceCraft.css";

interface OpenDocument { base: WorkspaceTextFile; draft: string; sourceRequest?: WorkspaceSourceRequest }
interface FileConflictState { key: string; disk: WorkspaceTextFile; openDialog: boolean }
export type WorkspaceSourceRequest = {
  cwd: string; source: SourceLink; directory?: boolean; column?: number; length?: number; expectedText?: string;
};

const failureText = (error: unknown) => error instanceof Error ? error.message : String(error);
const isDirty = (document: OpenDocument) => document.draft !== normalizeLineEndings(document.base.text);

export function WorkbenchFileEditor({ cwd, active, busy, revision, text, onSaved, onQuote, sourceRequest, onDocument }: {
  cwd: string;
  active: boolean;
  busy: boolean;
  revision: number;
  text: ReviewCopy;
  onSaved: () => void;
  onQuote: (text: string) => void;
  sourceRequest?: WorkspaceSourceRequest;
  onDocument?: (path: string) => void;
}) {
  const locale = text.save === "保存" ? "zh" : "en";
  const conflictCopy = ambientCopy(locale).fileConflict;
  const root = workbenchLayoutKey(cwd);
  const [folders, setFolders] = useState<Record<string, string>>({});
  const [paths, setPaths] = useState<Record<string, string>>({});
  const [documents, setDocuments] = useState<Record<string, OpenDocument>>({});
  const [listing, setListing] = useState<{ key: string; data: WorkspaceFileList } | null>(null);
  const [errors, setErrors] = useState<{ key: string; message: string } | null>(null);
  const [tick, setTick] = useState(0);
  const [saving, setSaving] = useState(false);
  const [reload, setReload] = useState(false);
  const [selection, setSelection] = useState(false);
  const [conflict, setConflict] = useState<FileConflictState | null>(null);
  const [diffMode, setDiffMode] = useState<"unified" | "split">("unified");
  const editor = useRef<HTMLTextAreaElement>(null);
  const openedSource = useRef<WorkspaceSourceRequest>(undefined);
  const directory = folders[root] ?? "";
  const selected = paths[root] ?? "";
  const documentKey = JSON.stringify([root, selected]);
  const directoryKey = JSON.stringify([root, directory]);
  const document = documents[documentKey];
  const dirty = document ? isDirty(document) : false;
  const activeConflict = conflict?.key === documentKey ? conflict : null;

  useEffect(() => {
    if (!active || saving || sourceRequest?.cwd !== cwd || openedSource.current === sourceRequest) return;
    const target = sourceRequest.source.path;
    setErrors(null);
    if (sourceRequest.directory) {
      openedSource.current = sourceRequest;
      setPaths((current) => ({ ...current, [root]: "" }));
      setFolders((current) => ({ ...current, [root]: target }));
      return;
    }
    setPaths((current) => ({ ...current, [root]: target }));
    setFolders((current) => ({ ...current, [root]: target.split("/").slice(0, -1).join("/") }));
  }, [active, cwd, root, saving, sourceRequest]);

  useEffect(() => {
    if (!active || !document || !editor.current || sourceRequest?.cwd !== cwd || sourceRequest.source.path !== selected ||
      sourceRequest.directory || openedSource.current === sourceRequest) return;
    const exact = sourceRequest.column !== undefined;
    if (exact && !dirty && document.sourceRequest !== sourceRequest) return;
    openedSource.current = sourceRequest;
    const field = editor.current;
    const { line, endLine } = sourceRequest.source;
    field.focus();
    if (exact && dirty) { setErrors({ key: documentKey, message: text.unsavedSourceRange }); return; }
    if (!line) return;
    const lines = document.draft.split("\n");
    const finalLine = endLine ?? line;
    if (line > lines.length || finalLine > lines.length) {
      setErrors({ key: documentKey, message: text.unavailableSourceLine });
      return;
    }
    const offset = Math.max(0, (sourceRequest.column ?? 1) - 1);
    if (offset > lines[line - 1].length) { setErrors({ key: documentKey, message: text.unavailableSourceLine }); return; }
    const start = lines.slice(0, line - 1).reduce((length, value) => length + value.length + 1, 0) + offset;
    const available = lines.slice(line - 1, finalLine).join("\n").length - offset;
    const count = sourceRequest.length ?? available;
    if (count > available || (sourceRequest.expectedText !== undefined &&
      document.draft.slice(start, start + count) !== sourceRequest.expectedText)) {
      setErrors({ key: documentKey, message: text.unavailableSourceLine });
      return;
    }
    field.setSelectionRange(start, start + count);
    const lineHeight = Number.parseFloat(getComputedStyle(field).lineHeight) || 18;
    field.scrollTop = Math.max(0, (line - 3) * lineHeight);
    setSelection(count > 0);
  }, [active, cwd, dirty, document, documentKey, selected, sourceRequest, text.unavailableSourceLine, text.unsavedSourceRange]);

  useEffect(() => {
    const list = window.beichen.listWorkbenchFiles;
    if (!active || !list) return;
    let live = true;
    void list({ path: directory || undefined }).then((data) => {
      if (live) setListing({ key: directoryKey, data });
    }, (error) => { if (live) setErrors({ key: directoryKey, message: failureText(error) }); });
    return () => { live = false; };
  }, [active, directory, directoryKey, revision, tick]);

  useEffect(() => {
    const read = window.beichen.readWorkbenchFile;
    if (!active || !selected || !read || dirty) return;
    let live = true;
    const linked = sourceRequest?.cwd === cwd && sourceRequest.source.path === selected ? sourceRequest : undefined;
    void read({ path: selected }).then((base) => {
      if (live) setDocuments((current) => current[documentKey] && isDirty(current[documentKey])
        ? current : { ...current, [documentKey]: { base, draft: normalizeLineEndings(base.text), sourceRequest: linked } });
    }, (error) => { if (live) setErrors({ key: documentKey, message: failureText(error) }); });
    return () => { live = false; };
  }, [active, cwd, dirty, documentKey, revision, selected, sourceRequest, tick]);

  // Detect external on-disk modifications while the editor holds unsaved changes.
  useEffect(() => {
    const read = window.beichen.readWorkbenchFile;
    if (!active || !selected || !read || !dirty || !document) return;
    let live = true;
    const checkDisk = () => {
      void read({ path: selected }).then((disk) => {
        if (!live) return;
        if (hasExternalFileConflict(document.base, disk)) {
          setConflict((current) => ({
            key: documentKey,
            disk,
            openDialog: current?.key === documentKey ? current.openDialog : false,
          }));
        } else {
          setConflict((current) => (current?.key === documentKey ? null : current));
        }
      }).catch(() => undefined);
    };
    checkDisk();
    window.addEventListener("focus", checkDisk);
    return () => {
      live = false;
      window.removeEventListener("focus", checkDisk);
    };
  }, [active, dirty, document, documentKey, revision, selected, tick]);

  const conflictDiff = useMemo(() => {
    if (!activeConflict || !document) return null;
    return computeLineDiff(activeConflict.disk.text, document.draft);
  }, [activeConflict, document]);

  const conflictSplitRows = useMemo(() => {
    if (!conflictDiff || diffMode !== "split") return [];
    return toSideBySideRows(conflictDiff.rows);
  }, [conflictDiff, diffMode]);

  const refreshDocument = () => {
    setErrors(null);
    setReload(false);
    setConflict((current) => (current?.key === documentKey ? null : current));
    setDocuments((current) => {
      const next = { ...current };
      delete next[documentKey];
      return next;
    });
    setTick((value) => value + 1);
  };

  const applyDiskReload = (disk: WorkspaceTextFile) => {
    setErrors(null);
    setReload(false);
    setConflict(null);
    setDocuments((current) => ({
      ...current,
      [documentKey]: { base: disk, draft: normalizeLineEndings(disk.text) },
    }));
  };

  const save = async (overrideRevision?: string) => {
    const write = window.beichen.saveWorkbenchFile;
    const read = window.beichen.readWorkbenchFile;
    if (!write || busy || saving || !document || !dirty || document.base.readOnly) return;

    // If an external modification is already known and the user didn't explicitly confirm overwrite,
    // open the conflict diff dialog instead of silently overwriting disk.
    if (!overrideRevision && activeConflict) {
      setConflict({ ...activeConflict, openDialog: true });
      return;
    }

    setSaving(true);
    setErrors(null);
    try {
      const targetRevision = overrideRevision ?? document.base.revision;
      const base = await write({ path: selected, revision: targetRevision, text: document.draft });
      setDocuments((current) => ({ ...current, [documentKey]: { base, draft: normalizeLineEndings(base.text) } }));
      setConflict((current) => (current?.key === documentKey ? null : current));
      onSaved();
    } catch (error) {
      if (isFileConflictError(error) && read) {
        try {
          const disk = await read({ path: selected });
          setConflict({ key: documentKey, disk, openDialog: true });
          return;
        } catch {
          // Fall through to standard error message if re-reading disk also fails.
        }
      }
      setErrors({ key: documentKey, message: failureText(error) });
    } finally {
      setSaving(false);
    }
  };

  const quote = () => {
    const field = editor.current;
    if (!document || !field || field.selectionStart === field.selectionEnd) return;
    const line = document.draft.slice(0, field.selectionStart).split("\n").length;
    const content = document.draft.slice(field.selectionStart, field.selectionEnd);
    onQuote(`${document.base.path}:${line}\n${content.split("\n").map((part) => `> ${part}`).join("\n")}`);
  };
  const fileList = listing?.key === directoryKey ? listing.data : null;
  const error = errors?.key === documentKey || errors?.key === directoryKey ? errors.message : "";
  return (
    <section className="wb-review-panel wb-files" aria-label={text.files}>
      <div className="wb-review-toolbar">
        {directory ? (
          <WorkbenchIconButton label={text.parent} onClick={() => {
            setErrors(null);
            setFolders((current) => ({ ...current, [root]: directory.split("/").slice(0, -1).join("/") }));
          }}><ArrowUp size={14} /></WorkbenchIconButton>
        ) : null}
        <strong title={directory || cwd}>{directory || text.files}</strong>
        <WorkbenchIconButton label={text.refresh} onClick={() => { setErrors(null); setTick((value) => value + 1); }}><RefreshCw size={14} /></WorkbenchIconButton>
      </div>
      <div className="wb-review-files" data-dock-scroll="file-list">
        {fileList?.entries.map((entry) => (
          <button className="wb-selectable" type="button" key={entry.path} title={entry.path} aria-current={entry.path === selected ? "true" : undefined}
            disabled={saving} onClick={() => {
              setSelection(false);
              setErrors(null);
              if (entry.kind === "directory") setFolders((current) => ({ ...current, [root]: entry.path }));
              else if (onDocument && /\.(?:pdf|png|jpe?g|webp)$/i.test(entry.name)) onDocument(entry.path);
              else setPaths((current) => ({ ...current, [root]: entry.path }));
            }}>
            {entry.kind === "directory" ? <Folder size={15} /> : <FileText size={15} />}
            <span>{entry.name}</span>
            {documents[JSON.stringify([root, entry.path])] && isDirty(documents[JSON.stringify([root, entry.path])])
              ? <small>{text.unsaved}</small> : null}
          </button>
        ))}
        {!fileList?.entries.length && !error ? <p className="wb-empty">{fileList ? text.noFiles : text.loading}</p> : null}
        {fileList?.truncated ? <p className="wb-empty">{text.truncated}</p> : null}
      </div>
      {error ? <p className="wb-error" role="alert">{error}</p> : null}
      {activeConflict ? (
        <div className="amb-conflict-banner" role="alert" data-testid="file-conflict-banner">
          <span className="amb-conflict-banner-text">
            <TriangleAlert size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>{conflictCopy.banner}</span>
          </span>
          <button
            type="button"
            className="wb-btn"
            data-testid="file-conflict-compare-btn"
            onClick={() => setConflict({ ...activeConflict, openDialog: true })}
          >
            {conflictCopy.compare}
          </button>
        </div>
      ) : null}
      {document ? (
        <>
          <div className="wb-review-toolbar">
            <strong title={selected}>{selected}</strong>
            <small>{document.base.readOnly ? text.readOnly : dirty ? text.unsaved : text.saved}</small>
          </div>
          <textarea ref={editor} className="wb-file-editor" aria-label={text.editor} data-dock-scroll="file-editor" data-dock-focus="file-editor" data-calm-focus="true"
            value={document.draft} spellCheck={false} wrap="off" readOnly={document.base.readOnly || saving}
            onSelect={(event) => setSelection(event.currentTarget.selectionStart !== event.currentTarget.selectionEnd)}
            onChange={(event) => {
              const draft = event.currentTarget.value;
              setDocuments((current) => ({ ...current, [documentKey]: { base: document.base, draft } }));
            }}
            onKeyDown={(event) => {
              if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
                event.preventDefault();
                void save();
              }
            }} />
          <div className="wb-review-actions">
            {window.beichen.saveWorkbenchFile && !document.base.readOnly ? (
              <button className="wb-btn" type="button" disabled={busy || saving || !dirty} onClick={() => void save()}>{text.save}</button>
            ) : null}
            <button className="wb-btn" type="button" disabled={saving} onClick={() => dirty ? setReload(true) : refreshDocument()}>{text.reload}</button>
            {selection ? <button className="wb-btn" type="button" onClick={quote}>{text.quote}</button> : null}
          </div>
        </>
      ) : <p className="wb-empty">{selected && !error ? text.loading : !selected ? text.openFile : ""}</p>}
      {reload ? <WorkbenchDialog label={text.reload} close={() => setReload(false)}>
        <div className="wb-session-editor">
          <p>{text.replaceDraft}</p>
          <div className="wb-modal-actions">
            <button className="wb-btn" type="button" onClick={() => setReload(false)}>{text.cancel}</button>
            <button className="wb-btn" type="button" onClick={refreshDocument}>{text.reload}</button>
          </div>
        </div>
      </WorkbenchDialog> : null}
      {activeConflict?.openDialog && document && conflictDiff ? (
        <WorkbenchDialog label={conflictCopy.title} close={() => setConflict({ ...activeConflict, openDialog: false })}>
          <div className="amb-conflict-dialog" data-testid="file-conflict-dialog">
            <div className="amb-conflict-header">
              <div>
                <strong>{conflictCopy.title}</strong>
                <p className="amb-conflict-summary">{conflictCopy.description(selected)}</p>
                <p className="amb-conflict-summary">
                  {conflictDiff.identical
                    ? conflictCopy.identical
                    : conflictCopy.summary(conflictDiff.added, conflictDiff.removed)}
                </p>
              </div>
              <div className="wb-segmented" role="radiogroup" aria-label={text.layout}>
                <button
                  type="button"
                  role="radio"
                  aria-checked={diffMode === "unified"}
                  className="wb-segment"
                  onClick={() => setDiffMode("unified")}
                >
                  {conflictCopy.unified}
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={diffMode === "split"}
                  className="wb-segment"
                  onClick={() => setDiffMode("split")}
                >
                  {conflictCopy.split}
                </button>
              </div>
            </div>

            <div className="amb-conflict-diff-box" data-testid="file-conflict-diff">
              {diffMode === "split" ? (
                <>
                  <div className="amb-conflict-split-header">
                    <span>{conflictCopy.diskHeading}</span>
                    <span>{conflictCopy.localHeading}</span>
                  </div>
                  {conflictSplitRows.map((pair, index) => (
                    <div key={index} className="amb-conflict-row is-split">
                      <span className="amb-conflict-cell-num amb-conflict-side" data-kind={pair.left?.kind}>
                        {pair.left?.line ?? ""}
                      </span>
                      <span className="amb-conflict-cell-code amb-conflict-side" data-kind={pair.left?.kind}>
                        {pair.left?.text ?? ""}
                      </span>
                      <span className="amb-conflict-cell-num amb-conflict-side amb-conflict-side-divider" data-kind={pair.right?.kind}>
                        {pair.right?.line ?? ""}
                      </span>
                      <span className="amb-conflict-cell-code amb-conflict-side" data-kind={pair.right?.kind}>
                        {pair.right?.text ?? ""}
                      </span>
                    </div>
                  ))}
                </>
              ) : (
                conflictDiff.rows.map((row, index) => (
                  <div key={index} className="amb-conflict-row" data-kind={row.kind}>
                    <span className="amb-conflict-cell-num">{row.diskLine ?? ""}</span>
                    <span className="amb-conflict-cell-num">{row.localLine ?? ""}</span>
                    <span className="amb-conflict-cell-sign">
                      {row.kind === "add" ? "+" : row.kind === "remove" ? "−" : " "}
                    </span>
                    <span className="amb-conflict-cell-code">{row.text}</span>
                  </div>
                ))
              )}
            </div>

            <div className="wb-modal-actions">
              <button
                type="button"
                className="wb-btn"
                data-testid="file-conflict-cancel"
                onClick={() => setConflict({ ...activeConflict, openDialog: false })}
              >
                {conflictCopy.cancel}
              </button>
              <button
                type="button"
                className="wb-btn"
                disabled={saving}
                data-testid="file-conflict-reload"
                onClick={() => applyDiskReload(activeConflict.disk)}
              >
                {conflictCopy.reload}
              </button>
              <button
                type="button"
                className="wb-btn wb-btn--primary"
                disabled={busy || saving}
                data-testid="file-conflict-overwrite"
                onClick={() => void save(activeConflict.disk.revision)}
              >
                {saving ? conflictCopy.overwriting : conflictCopy.overwrite}
              </button>
            </div>
          </div>
        </WorkbenchDialog>
      ) : null}
    </section>
  );
}
