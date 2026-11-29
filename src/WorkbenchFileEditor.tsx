import { useEffect, useRef, useState } from "react";
import { ArrowUp, FileText, Folder, RefreshCw } from "lucide-react";
import { WorkbenchDialog, WorkbenchIconButton } from "./WorkbenchControls";
import { workbenchLayoutKey } from "./workbenchState";
import type { ReviewCopy } from "./reviewCopy";
import type { WorkspaceFileList, WorkspaceTextFile } from "./reviewTypes";
import type { SourceLink } from "../electron/artifacts/contracts";

interface OpenDocument { base: WorkspaceTextFile; draft: string; sourceRequest?: WorkspaceSourceRequest }
export type WorkspaceSourceRequest = {
  cwd: string; source: SourceLink; directory?: boolean; column?: number; length?: number; expectedText?: string;
};

const normalize = (text: string) => text.replace(/\r\n|\r/g, "\n");
const failureText = (error: unknown) => error instanceof Error ? error.message : String(error);
const isDirty = (document: OpenDocument) => document.draft !== normalize(document.base.text);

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
  const editor = useRef<HTMLTextAreaElement>(null);
  const openedSource = useRef<WorkspaceSourceRequest>(undefined);
  const directory = folders[root] ?? "";
  const selected = paths[root] ?? "";
  const documentKey = JSON.stringify([root, selected]);
  const directoryKey = JSON.stringify([root, directory]);
  const document = documents[documentKey];
  const dirty = document ? isDirty(document) : false;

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
        ? current : { ...current, [documentKey]: { base, draft: normalize(base.text), sourceRequest: linked } });
    }, (error) => { if (live) setErrors({ key: documentKey, message: failureText(error) }); });
    return () => { live = false; };
  }, [active, cwd, dirty, documentKey, revision, selected, sourceRequest, tick]);

  const refreshDocument = () => {
    setErrors(null);
    setReload(false);
    setDocuments((current) => {
      const next = { ...current };
      delete next[documentKey];
      return next;
    });
    setTick((value) => value + 1);
  };
  const save = async () => {
    const write = window.beichen.saveWorkbenchFile;
    if (!write || busy || saving || !document || !dirty || document.base.readOnly) return;
    setSaving(true);
    setErrors(null);
    try {
      const base = await write({ path: selected, revision: document.base.revision, text: document.draft });
      setDocuments((current) => ({ ...current, [documentKey]: { base, draft: normalize(base.text) } }));
      onSaved();
    } catch (error) {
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
      {document ? (
        <>
          <div className="wb-review-toolbar">
            <strong title={selected}>{selected}</strong>
            <small>{document.base.readOnly ? text.readOnly : dirty ? text.unsaved : text.saved}</small>
          </div>
          <textarea ref={editor} className="wb-file-editor" aria-label={text.editor} data-dock-scroll="file-editor" data-dock-focus="file-editor"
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
    </section>
  );
}
