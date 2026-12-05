import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { BookOpen, Download, Play, RefreshCw, Sparkles, Square, Upload, X } from "lucide-react";
import type { Locale } from "./types";
import type { SkillChoice, SkillDescriptor, SkillLibraryApi, SkillLibraryView, SkillPackPreview, SkillPreview } from "./skillLibraryTypes";
import "./workbenchSkillLibrary.css";

// The host accepts at most 12 KB of question text for the separate role.
const MAX_QUESTION_BYTES = 12 * 1024;

const copy = {
  zh: {
    title: "技能库", refresh: "刷新", loading: "正在读取技能目录…", allow: "启用当前项目的技能目录",
    discovery: "读取当前目录及上层的 .agents/skills 和 .claude/skills，止于仓库根目录。只读取名称与说明，打开时才读取完整指令。",
    empty: "当前项目没有已授权的技能。", disabled: "启用后才会读取当前项目的技能目录。", preview: "查看指令", close: "关闭预览",
    overshadowed: "存在同名优先项", agents: "AGENTS 技能", claude: "Claude 技能", pack: "团队包", snapshot: "已授权导入",
    imports: "现有授权快照", adopt: "加入当前项目", export: "导出所选技能", import: "打开团队包", distill: "从当前会话提炼技能", add: "确认导入",
    cancel: "取消", resources: "可按需读取的资料", review: "核验团队包", fileCount: "个文件", selected: "选择导出",
    question: "给独立会话的问题", run: "在独立会话运行", running: "技能会话运行中…", result: "技能会话结果", stop: "停止",
    isolation: "点击运行后才会用当前模型创建新的只读 Pi 会话。会话从零条消息开始，只能读取这个技能的资料，不会改动当前对话。",
    unavailable: "此处的独立运行服务不可用。", error: "技能操作未完成。", saved: "团队包已保存", imported: "团队包已导入",
    discoveryIssues: "发现时遇到的问题", stopped: "已停止技能会话。", shortcut: "Ctrl+Enter 运行", tooLong: "问题过长，请控制在 12 KB 以内。",
    previewing: "正在读取团队包…", exporting: "正在导出…", none: "勾选技能后可导出", chosen: (count: number) => `已选 ${count} 个技能`,
    errors: {
      scope_unavailable: "当前会话正在切换或已结束，请稍后重试。", policy_changed: "项目技能设置已变化，请刷新后重试。",
      selection_stale: "技能已在磁盘上变化，请刷新后重新选择。", source_changed: "技能文件正在变化，请稍后刷新。",
      pack_already_exists: "该位置已有同名文件。请换一个文件名导出，现有文件保持不变。", pack_path_invalid: "请选择 .beichen-skills.json 团队包文件。",
      pack_invalid: "这不是有效的北辰技能团队包。", checksum_mismatch: "团队包校验失败，内容可能已被改动。", pack_limit: "团队包超出大小或数量限制。",
      pack_preview_stale: "核验已过期或会话已切换，请重新打开团队包。", pack_preview_limit: "待确认的团队包过多，请先确认或取消。",
      resource_collision: "团队包内存在冲突的文件路径。", manifest_invalid: "SKILL.md 的头部格式无效。", role_unavailable: "已有技能会话在运行。",
      role_model_unavailable: "当前模型无法用于独立技能会话。", role_model_changed: "模型已切换，技能会话已停止。",
      role_timeout: "技能会话超时。", role_boot_timeout: "技能会话启动超时。", role_worker_unavailable: "无法启动技能会话进程。",
      role_worker_closed: "技能会话进程已退出。", role_result_unavailable: "技能会话没有返回可用的回答。", role_question_invalid: "问题为空或过长。",
      invocation_unavailable: "这个技能不允许手动运行。",
    } as Record<string, string>,
  },
  en: {
    title: "Skill library", refresh: "Refresh", loading: "Reading skill catalogue…", allow: "Enable this project's skill sources",
    discovery: "Reads .agents/skills and .claude/skills from this directory up to the repository root. Only names and descriptions are read until you open a skill.",
    empty: "This project has no authorized skills.", disabled: "Enable the project sources to read its skills.", preview: "Review instructions", close: "Close preview",
    overshadowed: "Another source takes precedence", agents: "AGENTS skill", claude: "Claude skill", pack: "Team pack", snapshot: "Authorized import",
    imports: "Authorized snapshots", adopt: "Add to this project", export: "Export selected skills", import: "Open team pack", distill: "Distill from session", add: "Confirm import",
    cancel: "Cancel", resources: "On-demand resources", review: "Verified team pack", fileCount: "files", selected: "Select for export",
    question: "Question for the separate session", run: "Run in separate session", running: "Skill session running…", result: "Skill session result", stop: "Stop",
    isolation: "Only Run creates a fresh read-only Pi session with the current model. It starts with zero messages, can read only this skill's resources and leaves this conversation unchanged.",
    unavailable: "The separate session is unavailable here.", error: "Skill operation could not finish.", saved: "Team pack saved", imported: "Team pack imported",
    discoveryIssues: "Discovery issues", stopped: "The skill session was stopped.", shortcut: "Ctrl+Enter to run", tooLong: "Keep the question under 12 KB.",
    previewing: "Reading the team pack…", exporting: "Exporting…", none: "Select skills to export", chosen: (count: number) => `${count} selected`,
    errors: {
      scope_unavailable: "The session is switching or has ended. Try again in a moment.", policy_changed: "The project skill setting changed. Refresh and try again.",
      selection_stale: "The skill changed on disk. Refresh and select it again.", source_changed: "The skill files are changing. Refresh shortly.",
      pack_already_exists: "A file with this name already exists there. Export under a new name; the existing file was left unchanged.",
      pack_path_invalid: "Choose a .beichen-skills.json team pack.", pack_invalid: "This is not a valid Beichen skill team pack.",
      checksum_mismatch: "The team pack failed verification; its contents may have been altered.", pack_limit: "The team pack exceeds the size or count limits.",
      pack_preview_stale: "The verification expired or the session switched. Open the team pack again.", pack_preview_limit: "Too many packs are waiting. Confirm or cancel one first.",
      resource_collision: "The team pack contains colliding file paths.", manifest_invalid: "The SKILL.md header is not valid.", role_unavailable: "A skill session is already running.",
      role_model_unavailable: "The current model cannot be used for a separate skill session.", role_model_changed: "The model changed, so the skill session stopped.",
      role_timeout: "The skill session timed out.", role_boot_timeout: "The skill session did not start in time.", role_worker_unavailable: "The skill session process could not start.",
      role_worker_closed: "The skill session process exited.", role_result_unavailable: "The skill session returned no usable answer.", role_question_invalid: "The question is empty or too long.",
      invocation_unavailable: "This skill cannot be run manually.",
    } as Record<string, string>,
  },
} as const;

type Scoped<T> = { scope: string; value: T };
type ActiveWork = { scope: string; type: "update" | "run" | "import" | "export" };
function choice({ id, version }: SkillDescriptor): SkillChoice { return { id, version }; }
function code(reason: unknown) { return /skill_([a-z_]+)/.exec(String(reason instanceof Error ? reason.message : reason))?.[1] ?? ""; }
function bytes(value: string) { return new TextEncoder().encode(value).length; }
function size(value: number, locale: Locale) {
  if (value < 1024) return `${value} B`;
  return `${(value / 1024).toLocaleString(locale === "zh" ? "zh-CN" : "en-US", { maximumFractionDigits: 1 })} KB`;
}

export function WorkbenchSkillLibraryPanel({ api, locale, scopeKey, active = true }: {
  api: SkillLibraryApi;
  locale: Locale;
  scopeKey: string;
  /** False while the panel is kept mounted behind another inspector tab. */
  active?: boolean;
}) {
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
  const current = useRef(scopeKey);
  const previewHeading = useRef<HTMLElement>(null);
  const returnFocus = useRef<string>(undefined);
  const list = useRef<HTMLUListElement>(null);
  const answer = useRef<HTMLDivElement>(null);
  const wasActive = useRef(active);
  const data = catalog?.scope === scopeKey ? catalog.value : undefined;
  const inspected = preview?.scope === scopeKey ? preview.value : undefined;
  const imported = pack?.scope === scopeKey ? pack.value : undefined;
  const status = message?.scope === scopeKey ? message.value : undefined;
  const task = work?.scope === scopeKey ? work.type : undefined;
  const marked = selected?.scope === scopeKey ? selected.value : undefined;
  const query = question?.scope === scopeKey ? question.value : "";
  const result = outcome?.scope === scopeKey ? outcome.value : undefined;
  const tooLong = bytes(query) > MAX_QUESTION_BYTES;
  const refresh = () => setRevision((value) => value + 1);

  useLayoutEffect(() => {
    current.current = scopeKey;
    setSelected(undefined);
    setQuestion(undefined);
    setPreview(undefined);
    setPack(undefined);
    setOutcome(undefined);
    setMessage(undefined);
  }, [scopeKey]);

  // Re-read the catalogue when the tab is shown again, unless work is in flight.
  useEffect(() => {
    if (active && !wasActive.current && !task) refresh();
    wasActive.current = active;
  }, [active, task]);

  useEffect(() => {
    let live = true;
    void api.view().then(
      (value) => { if (live) setCatalog({ scope: scopeKey, value }); },
      (error) => { if (live) setMessage({ scope: scopeKey, value: failure(error), }); },
    );
    return () => { live = false; };
  }, [api, scopeKey, revision]);

  useEffect(() => {
    if (inspected) previewHeading.current?.focus();
  }, [inspected]);

  // A finished role answer is brought into view next to its question.
  useEffect(() => {
    if (result) answer.current?.scrollIntoView({ block: "nearest" });
  }, [result]);

  function failure(error: unknown) {
    return { text: text.errors[code(error)] ?? text.error, error: true, detail: String(error) };
  }

  async function invoke<T>(type: ActiveWork["type"], operation: () => Promise<T>, done?: (value: T) => void) {
    const scope = scopeKey;
    setWork({ scope, type });
    setMessage(undefined);
    try {
      const value = await operation();
      if (current.current === scope) done?.(value);
    } catch (error) {
      if (current.current !== scope) return;
      if (code(error) === "role_cancelled") setMessage({ scope, value: { text: text.stopped } });
      else setMessage({ scope, value: failure(error) });
    } finally {
      setWork((previous) => previous?.scope === scope ? undefined : previous);
    }
  }

  function toggle(item: SkillDescriptor) {
    const values = new Map(marked);
    if (values.has(item.id)) values.delete(item.id);
    else values.set(item.id, choice(item));
    setSelected({ scope: scopeKey, value: values });
  }

  function closePreview() {
    const id = returnFocus.current;
    setPreview(undefined);
    setOutcome(undefined);
    window.requestAnimationFrame(() => {
      const target = id ? list.current?.querySelector<HTMLButtonElement>(`[data-skill-preview="${CSS.escape(id)}"]`) : undefined;
      target?.focus();
    });
  }

  function run(skill: SkillDescriptor) {
    if (task || !query.trim() || tooLong) return;
    setOutcome(undefined);
    void invoke("run", () => api.run({ ...choice(skill), question: query }), ({ text: reply }) => setOutcome({ scope: scopeKey, value: reply }));
  }

  function questionKey(event: KeyboardEvent<HTMLTextAreaElement>, skill: SkillDescriptor) {
    if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey) || event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    run(skill);
  }

  const choices = [...(marked?.values() ?? [])];
  const busyLabel = task === "import" ? text.previewing : task === "export" ? text.exporting : undefined;

  return <section className="wb-skill-library" aria-label={text.title} aria-busy={Boolean(task)}>
    <header><strong><BookOpen size={16} aria-hidden="true" />{text.title}</strong>
      <button className="wb-icon-btn" type="button" aria-label={text.refresh} title={text.refresh} disabled={Boolean(task)} onClick={() => { setMessage(undefined); refresh(); }}>
        <RefreshCw size={14} aria-hidden="true" />
      </button>
    </header>
    <div aria-live="polite" className="wb-skill-status">
      {status ? <p role={status.error ? "alert" : "status"} className={status.error ? "wb-skill-failure" : ""} title={status.detail}>{status.text}</p> : null}
      {!data && !status ? <p role="status">{text.loading}</p> : null}
      {busyLabel ? <p role="status">{busyLabel}</p> : null}
    </div>
    {data ? <>
      <label className="wb-skill-policy">
        <span><input className="wb-skill-check" type="checkbox" checked={data.policy.enabled} disabled={Boolean(task)} onChange={(event) => {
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
      <div className="wb-skill-actions">
        <button className="wb-btn" type="button" data-testid="skill-distill-trigger" disabled={Boolean(task)}
          onClick={() => window.dispatchEvent(new CustomEvent("beichen:wave4-command", { detail: { action: "skill-distill", open: true } }))}>
          <Sparkles size={13} aria-hidden="true" />{text.distill}
        </button>
        {data.sharingAvailable ? <>
          <button className="wb-btn" type="button" disabled={Boolean(task)} onClick={() => void invoke("import", api.previewImport,
            (value) => setPack(value ? { scope: scopeKey, value } : undefined))}><Upload size={13} aria-hidden="true" />{text.import}</button>
          <button className="wb-btn" type="button" disabled={Boolean(task) || !choices.length} title={choices.length ? undefined : text.none}
            onClick={() => void invoke("export", () => api.export({ choices }), (saved) => {
              if (saved) setMessage({ scope: scopeKey, value: { text: `${text.saved} · ${saved.filename} · ${size(saved.bytes, locale)}` } });
            })}><Download size={13} aria-hidden="true" />{text.export}</button>
          <small aria-live="polite">{choices.length ? text.chosen(choices.length) : text.none}</small>
        </> : null}
      </div>
      {imported ? <section className="wb-skill-box wb-skill-pack" aria-label={text.review}>
        <strong>{text.review}</strong><code>{imported.filename}</code>
        <ul>{imported.skills.map((skill) => <li key={skill.version}>
          <strong>{skill.name}</strong> · {skill.fileCount} {text.fileCount} · {size(skill.bytes, locale)}
          {skill.description ? <small>{skill.description}</small> : null}
        </li>)}</ul>
        <div className="wb-skill-actions">
          <button className="wb-btn" type="button" disabled={Boolean(task)} onClick={() => void invoke("update", () => api.cancelImport({ token: imported.token }),
            () => setPack(undefined))}>{text.cancel}</button>
          <button type="button" className="wb-btn wb-btn--primary wb-skill-primary" disabled={Boolean(task)} onClick={() => void invoke("update", () => api.import({ token: imported.token }), () => {
            setPack(undefined);
            setMessage({ scope: scopeKey, value: { text: text.imported } });
            refresh();
          })}>{text.add}</button>
        </div>
      </section> : null}
      {data.skills.length ? <ul ref={list} className="wb-skill-list">
        {data.skills.map((item) => <li key={item.id} className="wb-skill-box" data-skill-kind={item.kind}>
          <div className="wb-skill-row">
            <strong>{item.name}</strong>
            {data.sharingAvailable ? <input className="wb-skill-check" type="checkbox" checked={marked?.has(item.id) ?? false} disabled={Boolean(task)}
              aria-label={`${text.selected} · ${item.name}`} onChange={() => toggle(item)} /> : null}
          </div>
          <p>{item.description}</p>
          <small>{text[item.kind]}{item.kind === "agents" || item.kind === "claude" ? ` · ${item.source}` : ""}</small>
          {item.effective === false ? <small className="wb-skill-shadowed">{text.overshadowed}</small> : null}
          {item.userInvocable ? <button className="wb-btn" type="button" data-skill-preview={item.id} disabled={Boolean(task)}
            aria-expanded={inspected?.skill.id === item.id} onClick={() => void invoke("update", () => api.open(choice(item)), (value) => {
              returnFocus.current = item.id;
              setPreview({ scope: scopeKey, value });
              setOutcome(undefined);
              setQuestion(undefined);
            })}>{text.preview}</button> : null}
        </li>)}
      </ul> : <div className="wb-skill-empty"><p>{text.empty}</p>{data.policy.enabled ? null : <small>{text.disabled}</small>}</div>}
      {data.imports.length ? <details className="wb-disclosure wb-skill-box"><summary>{text.imports}</summary>
        <ul className="wb-skill-list">{data.imports.map(({ id, title, revision, source }) => <li key={id} className="wb-skill-row">
          <span>{title} <small>{source}</small></span>
          <button className="wb-btn" type="button" disabled={Boolean(task)} onClick={() => void invoke("update", () => api.adopt({ id, revision }), refresh)}>{text.adopt}</button>
        </li>)}</ul>
      </details> : null}
      {data.issues.length ? <details className="wb-disclosure wb-skill-box"><summary>{text.discoveryIssues} ({data.issues.length})</summary>
        <ul>{data.issues.map(({ source, code: issue }, index) => <li key={`${source}:${index}`} title={issue}>{source} <small>{issue}</small></li>)}</ul>
      </details> : null}
      {inspected ? <section className="wb-skill-box wb-skill-preview" aria-label={inspected.skill.name}>
        <div className="wb-skill-row"><strong ref={previewHeading} tabIndex={-1}>{inspected.skill.name}</strong>
          <button className="wb-icon-btn" type="button" aria-label={text.close} title={text.close} disabled={task === "run"} onClick={closePreview}><X size={14} aria-hidden="true" /></button>
        </div>
        <pre>{inspected.body}</pre>
        {inspected.resources.length ? <details className="wb-disclosure"><summary>{text.resources} ({inspected.resources.length})</summary>
          <ul>{inspected.resources.map((item) => <li key={item}><code>{item}</code></li>)}</ul>
        </details> : null}
        {data.runAvailable ? <>
          <small>{text.isolation}</small>
          <label>{text.question}<textarea rows={3} value={query} disabled={task === "run"} aria-invalid={tooLong}
            aria-describedby="wb-skill-question-hint"
            onKeyDown={(event) => questionKey(event, inspected.skill)}
            onChange={(event) => setQuestion({ scope: scopeKey, value: event.currentTarget.value })} /></label>
          <small id="wb-skill-question-hint" className={tooLong ? "wb-skill-failure" : undefined}>{tooLong ? text.tooLong : text.shortcut}</small>
          <div className="wb-skill-actions">
            <button type="button" className="wb-btn wb-btn--primary wb-skill-primary" disabled={Boolean(task) || !query.trim() || tooLong} onClick={() => run(inspected.skill)}>
              <Play size={13} aria-hidden="true" />{text.run}</button>
            {task === "run" ? <><small role="status">{text.running}</small>
              <button className="wb-btn" type="button" onClick={() => { void api.stop().catch(() => {}); }}><Square size={12} aria-hidden="true" />{text.stop}</button></> : null}
          </div>
        </> : <small>{text.unavailable}</small>}
        {result ? <div ref={answer} className="wb-skill-result" role="region" aria-label={text.result}><strong>{text.result}</strong><pre>{result}</pre></div> : null}
      </section> : null}
    </> : null}
  </section>;
}
