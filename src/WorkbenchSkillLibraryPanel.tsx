import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { BookOpen, Download, RefreshCw, Upload, X } from "lucide-react";
import type { Locale } from "./types";
import type { SkillChoice, SkillDescriptor, SkillLibraryApi, SkillLibraryView, SkillPackPreview, SkillPreview } from "./skillLibraryTypes";
import "./workbenchSkillLibrary.css";

const copy = {
  zh: {
    title: "技能库", refresh: "刷新", loading: "正在读取技能目录…", allow: "启用当前项目的技能目录",
    discovery: "读取当前目录及上层的 .agents/skills 和 .claude/skills，止于仓库根目录。",
    empty: "当前项目没有已授权的技能。", preview: "查看指令", close: "关闭预览", overshadowed: "存在同名优先项",
    agents: "AGENTS 技能", claude: "Claude 技能", pack: "团队包", snapshot: "已授权导入",
    imports: "现有授权快照", adopt: "加入当前项目", export: "导出所选技能", import: "打开团队包", add: "确认导入",
    cancel: "取消", resources: "可按需读取的资料", review: "核验团队包", fileCount: "个文件", selected: "选择导出",
    question: "给独立会话的问题", run: "在独立会话运行", running: "技能会话运行中", result: "技能会话结果", stop: "停止",
    isolation: "使用当前模型创建新的只读 Pi 会话，可读取所选技能的资料。", unavailable: "此处的独立运行服务不可用。",
    error: "技能操作未完成。", saved: "团队包已保存", imported: "团队包已导入", discoveryIssues: "发现时遇到的问题",
  },
  en: {
    title: "Skill library", refresh: "Refresh", loading: "Reading skill catalogue…", allow: "Enable this project's skill sources",
    discovery: "Reads .agents/skills and .claude/skills from this directory up to the repository root.",
    empty: "This project has no authorized skills.", preview: "Review instructions", close: "Close preview", overshadowed: "Another source takes precedence",
    agents: "AGENTS skill", claude: "Claude skill", pack: "Team pack", snapshot: "Authorized import",
    imports: "Authorized snapshots", adopt: "Add to this project", export: "Export selected skills", import: "Open team pack", add: "Confirm import",
    cancel: "Cancel", resources: "On-demand resources", review: "Verified team pack", fileCount: "files", selected: "Select for export",
    question: "Question for the separate session", run: "Run in separate session", running: "Skill session running", result: "Skill session result", stop: "Stop",
    isolation: "Uses the current model in a fresh read-only Pi session with resources from this skill.", unavailable: "The separate session is unavailable here.",
    error: "Skill operation could not finish.", saved: "Team pack saved", imported: "Team pack imported", discoveryIssues: "Discovery issues",
  },
} as const;

type Scoped<T> = { scope: string; value: T };
type ActiveWork = { scope: string; type: "update" | "run" };
function choice({ id, version }: SkillDescriptor): SkillChoice { return { id, version }; }

export function WorkbenchSkillLibraryPanel({ api, locale, scopeKey }: { api: SkillLibraryApi; locale: Locale; scopeKey: string }) {
  const text = copy[locale];
  const [catalog, setCatalog] = useState<Scoped<SkillLibraryView>>();
  const [preview, setPreview] = useState<Scoped<SkillPreview>>();
  const [pack, setPack] = useState<Scoped<SkillPackPreview>>();
  const [message, setMessage] = useState<Scoped<{ text: string; error?: boolean; detail?: string }>>();
  const [outcome, setOutcome] = useState<Scoped<string>>();
  const [selected, setSelected] = useState<Scoped<Map<string, SkillChoice>>>();
  const [question, setQuestion] = useState<Scoped<string>>();
  const [work, setWork] = useState<ActiveWork>();
  const [revision, setRevision] = useState(0);
  const active = useRef(scopeKey);
  const data = catalog?.scope === scopeKey ? catalog.value : undefined;
  const inspected = preview?.scope === scopeKey ? preview.value : undefined;
  const imported = pack?.scope === scopeKey ? pack.value : undefined;
  const status = message?.scope === scopeKey ? message.value : undefined;
  const task = work?.scope === scopeKey ? work.type : undefined;
  const marked = selected?.scope === scopeKey ? selected.value : undefined;
  const query = question?.scope === scopeKey ? question.value : "";
  const result = outcome?.scope === scopeKey ? outcome.value : undefined;
  const refresh = () => setRevision((value) => value + 1);

  useLayoutEffect(() => {
    active.current = scopeKey;
    setSelected(undefined);
    setQuestion(undefined);
    setPreview(undefined);
    setPack(undefined);
    setOutcome(undefined);
    setMessage(undefined);
  }, [scopeKey]);

  useEffect(() => {
    let current = true;
    void api.view().then(
      (value) => { if (current) setCatalog({ scope: scopeKey, value }); },
      (error) => { if (current) setMessage({ scope: scopeKey, value: { text: text.error, error: true, detail: String(error) } }); },
    );
    return () => { current = false; };
  }, [api, scopeKey, revision, text.error]);

  async function invoke<T>(type: ActiveWork["type"], operation: () => Promise<T>, done?: (value: T) => void) {
    setWork({ scope: scopeKey, type });
    setMessage(undefined);
    try {
      const value = await operation();
      if (active.current === scopeKey) done?.(value);
    } catch (error) {
      if (active.current === scopeKey && !String(error).includes("skill_role_cancelled")) {
        setMessage({ scope: scopeKey, value: { text: text.error, error: true, detail: String(error) } });
      }
    } finally {
      setWork((previous) => previous?.scope === scopeKey ? undefined : previous);
    }
  }

  function toggle(item: SkillDescriptor) {
    const values = new Map(marked);
    if (values.has(item.id)) values.delete(item.id);
    else values.set(item.id, choice(item));
    setSelected({ scope: scopeKey, value: values });
  }

  const choices = [...(marked?.values() ?? [])];

  return <section className="wb-skill-library" aria-label={text.title}>
    <header><strong><BookOpen size={16} aria-hidden="true" />{text.title}</strong>
      <button type="button" aria-label={text.refresh} title={text.refresh} disabled={Boolean(task)} onClick={() => { setMessage(undefined); refresh(); }}>
        <RefreshCw size={14} />
      </button>
    </header>
    {status ? <p role={status.error ? "alert" : "status"} className={status.error ? "wb-skill-failure" : ""} title={status.detail}>{status.text}</p> : null}
    {!data && !status ? <p role="status">{text.loading}</p> : null}
    {data ? <>
      <label className="wb-skill-policy">
        <span><input type="checkbox" checked={data.policy.enabled} disabled={Boolean(task)} onChange={(event) => {
          const enabled = event.currentTarget.checked;
          void invoke("update", () => api.setProject({ enabled, revision: data.policy.revision }), () => {
            setPreview(undefined);
            setQuestion(undefined);
            setSelected(undefined);
            refresh();
          });
        }} />{text.allow}</span>
        <small>{text.discovery}</small>
      </label>
      {data.sharingAvailable ? <div className="wb-skill-actions">
        <button type="button" disabled={Boolean(task)} onClick={() => void invoke("update", api.previewImport,
          (value) => setPack(value ? { scope: scopeKey, value } : undefined))}><Upload size={13} />{text.import}</button>
        <button type="button" disabled={Boolean(task) || !choices.length} onClick={() => void invoke("update", () => api.export({ choices }), (saved) => {
          if (saved) setMessage({ scope: scopeKey, value: { text: `${text.saved} · ${saved.filename}` } });
        })}><Download size={13} />{text.export}</button>
      </div> : null}
      {imported ? <section className="wb-skill-box" aria-label={text.review}>
        <strong>{text.review}</strong><code>{imported.filename}</code>
        <ul>{imported.skills.map((skill) => <li key={skill.version}>{skill.name} · {skill.fileCount} {text.fileCount}</li>)}</ul>
        <div className="wb-skill-actions">
          <button type="button" disabled={Boolean(task)} onClick={() => void invoke("update", () => api.cancelImport({ token: imported.token }),
            () => setPack(undefined))}>{text.cancel}</button>
          <button type="button" disabled={Boolean(task)} onClick={() => void invoke("update", () => api.import({ token: imported.token }), () => {
            setPack(undefined);
            setMessage({ scope: scopeKey, value: { text: text.imported } });
            refresh();
          })}>{text.add}</button>
        </div>
      </section> : null}
      {data.skills.length ? <ul className="wb-skill-list">
        {data.skills.map((item) => <li key={item.id} className="wb-skill-box">
          <div className="wb-skill-row">
            <strong>{item.name}</strong>
            {data.sharingAvailable ? <input type="checkbox" checked={marked?.has(item.id) ?? false} disabled={Boolean(task)}
              aria-label={`${text.selected} · ${item.name}`} onChange={() => toggle(item)} /> : null}
          </div>
          <p>{item.description}</p>
          <small>{text[item.kind]}{item.kind === "agents" || item.kind === "claude" ? ` · ${item.source}` : ""}</small>
          {item.effective === false ? <small>{text.overshadowed}</small> : null}
          {item.userInvocable ? <button type="button" disabled={Boolean(task)} onClick={() => void invoke("update", () => api.open(choice(item)), (value) => {
            setPreview({ scope: scopeKey, value });
            setOutcome(undefined);
            setQuestion(undefined);
          })}>{text.preview}</button> : null}
        </li>)}
      </ul> : <p>{text.empty}</p>}
      {data.imports.length ? <details className="wb-skill-box"><summary>{text.imports}</summary>
        <ul className="wb-skill-list">{data.imports.map(({ id, title, revision, source }) => <li key={id} className="wb-skill-row">
          <span>{title} <small>{source}</small></span>
          <button type="button" disabled={Boolean(task)} onClick={() => void invoke("update", () => api.adopt({ id, revision }), refresh)}>{text.adopt}</button>
        </li>)}</ul>
      </details> : null}
      {data.issues.length ? <details className="wb-skill-box"><summary>{text.discoveryIssues}</summary>
        <ul>{data.issues.map(({ source, code }, index) => <li key={`${source}:${index}`} title={code}>{source}</li>)}</ul>
      </details> : null}
      {inspected ? <section className="wb-skill-box" aria-label={inspected.skill.name}>
        <div className="wb-skill-row"><strong>{inspected.skill.name}</strong>
          <button type="button" aria-label={text.close} title={text.close} disabled={Boolean(task)} onClick={() => setPreview(undefined)}><X size={14} /></button>
        </div>
        <pre>{inspected.body}</pre>
        {inspected.resources.length ? <details><summary>{text.resources}</summary>
          <ul>{inspected.resources.map((item) => <li key={item}><code>{item}</code></li>)}</ul>
        </details> : null}
        {data.runAvailable ? <>
          <small>{text.isolation}</small>
          <label>{text.question}<textarea rows={3} maxLength={8000} value={query} disabled={task === "run"}
            onChange={(event) => setQuestion({ scope: scopeKey, value: event.currentTarget.value })} /></label>
          <div className="wb-skill-actions">
            <button type="button" disabled={Boolean(task) || !query.trim()} onClick={() => {
              setOutcome(undefined);
              void invoke("run", () => api.run({ ...choice(inspected.skill), question: query }), ({ text: answer }) => setOutcome({ scope: scopeKey, value: answer }));
            }}>{text.run}</button>
            {task === "run" ? <><small role="status">{text.running}</small>
              <button type="button" onClick={() => { void api.stop().catch(() => {}); }}>{text.stop}</button></> : null}
          </div>
        </> : <small>{text.unavailable}</small>}
        {result ? <div className="wb-skill-result"><strong>{text.result}</strong><pre>{result}</pre></div> : null}
      </section> : null}
    </> : null}
  </section>;
}
