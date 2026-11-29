import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { FolderPlus, GitBranch, Paperclip, X } from "lucide-react";
import type { Locale } from "./types";
import type { ProjectReference, ProjectSetApi, ProjectSetView } from "./projectSetTypes";
import "./workbenchProjectSet.css";

const copy = {
  zh: {
    title: "项目目录", add: "添加引用目录", execution: "执行目录", primary: "当前会话目录", reference: "引用目录",
    remove: "移除目录", moved: "目录已变化，请重新选择。", environment: "执行环境", pending: "待核验", loading: "正在读取项目目录…",
    path: "相对文件路径", line: "起始行", preview: "预览引用", attach: "添加到输入", added: "引用已添加", excerpt: "已截取片段",
    failed: "项目目录操作未完成。", local: "本机", wsl: "WSL 2", container: "容器", ssh: "SSH",
  },
  en: {
    title: "Project folders", add: "Add reference folder", execution: "Execution directory", primary: "Current session folder", reference: "Reference folder",
    remove: "Remove folder", moved: "Folder changed. Choose it again.", environment: "Execution environment", pending: "Verification pending",
    loading: "Loading project folders…", path: "Relative file path", line: "Start line", preview: "Preview reference", attach: "Attach to prompt",
    added: "Reference attached", excerpt: "Excerpt clipped", failed: "Project folder action could not finish.", local: "Local", wsl: "WSL 2", container: "Container", ssh: "SSH",
  },
} as const;

type Scoped<T> = { scope: string; value: T };
type Draft = { path: string; line: string };

export function WorkbenchProjectSetPanel({ api, locale, scopeKey, onAttach }: {
  api: ProjectSetApi;
  locale: Locale;
  scopeKey: string;
  onAttach?: (value: ProjectReference) => void | boolean;
}) {
  const text = copy[locale];
  const [view, setView] = useState<Scoped<ProjectSetView>>();
  const [draftState, setDraft] = useState<Scoped<Draft>>();
  const [reference, setReference] = useState<Scoped<ProjectReference>>();
  const [status, setStatus] = useState<Scoped<{ error?: string }>>();
  const [pending, setPending] = useState<string>();
  const active = useRef(scopeKey);
  const data = view?.scope === scopeKey ? view.value : undefined;
  const draft = draftState?.scope === scopeKey ? draftState.value : { path: "", line: "1" };
  const preview = reference?.scope === scopeKey ? reference.value : undefined;
  const notice = status?.scope === scopeKey ? status.value : undefined;
  const busy = pending === scopeKey;
  const relativeTo = data?.folders.find((item) => item.id === data.referenceRootId);
  const readView = (value: ProjectSetView) => setView({ scope: scopeKey, value });
  const changeDraft = (value: Draft) => { setDraft({ scope: scopeKey, value }); setReference(undefined); setStatus(undefined); };
  useLayoutEffect(() => {
    active.current = scopeKey;
    setDraft(undefined);
    setReference(undefined);
    setStatus(undefined);
  }, [scopeKey]);
  useEffect(() => {
    let valid = true;
    void api.view().then((value) => { if (valid) setView({ scope: scopeKey, value }); },
      (reason) => { if (valid) setStatus({ scope: scopeKey, value: { error: String(reason) } }); });
    return () => { valid = false; };
  }, [api, scopeKey]);

  async function perform<T>(action: () => Promise<T>, completed?: (result: T) => void) {
    setPending(scopeKey);
    setStatus(undefined);
    try {
      const value = await action();
      if (active.current === scopeKey) completed?.(value);
    } catch (reason) {
      if (active.current === scopeKey) setStatus({ scope: scopeKey, value: { error: String(reason) } });
    } finally { setPending((value) => value === scopeKey ? undefined : value); }
  }

  function inspect(event: FormEvent) {
    event.preventDefault();
    if (!relativeTo?.available || !draft.path.trim()) return;
    void perform(() => api.preview({ rootId: relativeTo.id, path: draft.path.trim().replaceAll("\\", "/"), startLine: Number(draft.line) }),
      (value) => setReference({ scope: scopeKey, value }));
  }

  const env = data?.active.environment;
  return <section className="wb-project-set" aria-label={text.title}>
    <header><strong>{data?.title ?? text.title}</strong>
      <button className="wb-btn" type="button" disabled={busy || !data} onClick={() => void perform(async () => { await api.add({ locale }); return api.view(); }, readView)}>
        <FolderPlus size={14} aria-hidden="true" />{text.add}
      </button>
    </header>
    {notice ? <p role={notice.error ? "alert" : "status"} title={notice.error}>{notice.error ? text.failed : text.added}</p> : null}
    {!data && !notice ? <p role="status">{text.loading}</p> : null}
    {data ? <>
      <div className="wb-project-execution">
        <small>{text.execution}</small><code>{data.active.cwd}</code>
        {data.active.worktree ? <small><GitBranch size={13} aria-hidden="true" />{data.active.worktree.branch}</small> : null}
        {env ? <small>{text.environment} · {env.label ?? text[env.kind]}{!env.verified ? ` · ${text.pending}` : ""}</small> : null}
      </div>
      <ul className="wb-project-folders">
        {data.folders.map((folder) => <li key={folder.id}>
          <button type="button" className="wb-selectable wb-project-folder" aria-pressed={folder.id === data.referenceRootId} disabled={busy || !folder.available}
            onClick={() => void perform(async () => { await api.select({ id: folder.id }); return api.view(); },
              (value) => { setReference(undefined); readView(value); })}>
            <strong>{folder.label}</strong><small>{folder.primary ? text.primary : text.reference}{!folder.available ? ` · ${text.moved}` : ""}</small>
            {!folder.primary ? <code>{folder.path}</code> : null}
          </button>
          {!folder.primary ? <button className="wb-icon-btn" type="button" disabled={busy} aria-label={`${text.remove} · ${folder.label}`} title={text.remove}
            onClick={() => void perform(async () => { await api.remove({ id: folder.id }); return api.view(); },
              (value) => { setReference(undefined); readView(value); })}><X size={14} /></button> : null}
        </li>)}
      </ul>
      <form onSubmit={inspect}>
        <label>{text.path}<input required value={draft.path} onChange={(event) => changeDraft({ ...draft, path: event.currentTarget.value })} /></label>
        <label>{text.line}<input type="number" min="1" max="1048576" value={draft.line} required
          onChange={(event) => changeDraft({ ...draft, line: event.currentTarget.value })} /></label>
        <button className="wb-btn wb-btn--primary" type="submit" disabled={busy || !relativeTo?.available || !draft.path.trim()}>{text.preview}</button>
      </form>
      {preview ? <div className="wb-project-quote">
        <code>{preview.path} · {preview.startLine}</code>
        <pre>{preview.quote}</pre>
        {preview.truncated ? <small>{text.excerpt}</small> : null}
        {onAttach ? <button className="wb-btn" type="button" disabled={busy} onClick={() => {
          if (onAttach(preview) !== false) setStatus({ scope: scopeKey, value: {} });
        }}><Paperclip size={13} aria-hidden="true" />{text.attach}</button> : null}
      </div> : null}
    </> : null}
  </section>;
}
