import { useEffect, useRef, useState, type FormEvent } from "react";
import { PaneSelect } from "./design/MenuSelect";
import type { BrowserVerificationRoleStatus, VerificationDiagnostics, VerificationReport, VerificationViewport } from "../electron/browser-verifier/contracts";
import type { BrowserVerificationDesktopApi, BrowserVerificationModelChoice } from "./browserVerificationTypes";
import type { Locale } from "./types";
import "./workbenchBrowserVerification.css";

const copy = {
  en: {
    title: "Browser verification", address: "Local URL", instructions: "What should be verified?", model: "Verification model",
    chooseModel: "Choose a model",
    modelNeeded: "Choose a verification model to continue.", thinking: "Thinking", viewport: "Viewport", desktop: "Desktop", mobile: "Mobile", prepare: "Approve origin and prepare",
    preparing: "Preparing browser worker…", start: "Start verification with selected model", stop: "Cancel verification",
    phase: { preparing: "Preparing", prepared: "Ready to start", starting: "Connecting", running: "Verifying",
      finished: "Finished", failed: "Failed", cancelled: "Canceled" },
    result: { passed: "Passed", failed: "Failed", cancelled: "Canceled", unverified: "No assertion recorded" },
    pending: "Loading verification controls…", reports: "Saved verification runs", refresh: "Refresh runs", empty: "No verification runs here.",
    read: "Read run", completed: "Actions completed", screenshot: "View screenshot", image: "Verification screenshot",
    closeImage: "Close screenshot", invalid: "Enter a local URL and verification instructions up to 2,400 UTF-8 bytes.",
    approval: "Preparation opens the approved origin. Start sends the instructions to the selected model.",
    denied: "Origin approval was canceled.", noModels: "Choose a configured model in Settings to start verification.",
    plan: "Saved verification runs are available in Plan mode.",
    error: "Verification is unavailable for this session or model. Reopen this panel after your selection is ready.",
    failure: "The browser worker ended before verification completed.",
    action: { navigate: "Navigate", snapshot: "Inspect page", click: "Click", fill: "Fill", select: "Select", key: "Key",
      viewport: "Resize", wait: "Wait", assert: "Assert", screenshot: "Screenshot" },
    diagnostics: "Page errors", consoleErrors: "Console errors", networkFailures: "Failed requests",
    noErrors: "No console errors or failed requests.", errorSummary: "{console} console errors · {network} failed requests",
    failedOnErrors: "Failed because the page reported errors, even where every step passed.",
    blocked: "{n} requests outside the approved origin were blocked (not counted as page errors).", stepErrors: "{n} new page errors",
  },
  zh: {
    title: "浏览器验证", address: "本机 URL", instructions: "要验证什么？", model: "验证模型",
    chooseModel: "选择模型",
    modelNeeded: "请先选择验证模型。", thinking: "思考级别", viewport: "视口", desktop: "桌面", mobile: "移动端", prepare: "授权来源并准备",
    preparing: "正在准备浏览器进程…", start: "使用所选模型开始验证", stop: "取消验证",
    phase: { preparing: "准备中", prepared: "可以启动", starting: "连接中", running: "验证中",
      finished: "已结束", failed: "失败", cancelled: "已取消" },
    result: { passed: "通过", failed: "失败", cancelled: "已取消", unverified: "未记录断言" },
    pending: "正在读取验证控制…", reports: "已保存的验证记录", refresh: "刷新记录", empty: "此会话暂无验证记录。",
    read: "查看记录", completed: "已完成操作", screenshot: "查看截图", image: "验证截图",
    closeImage: "关闭截图", invalid: "请输入本机 URL，验证说明最多 2,400 个 UTF-8 字节。",
    approval: "准备操作会打开授权来源。启动时向所选模型发送验证说明。",
    denied: "来源授权已取消。", noModels: "请先在设置中选择已配置的模型。",
    plan: "计划模式可查看已保存的验证记录。",
    error: "此会话或模型的验证暂不可用。准备好所选配置后重新打开此面板。",
    failure: "浏览器进程在验证完成前结束。",
    action: { navigate: "导航", snapshot: "查看页面", click: "点击", fill: "填写", select: "选择", key: "按键",
      viewport: "调整视口", wait: "等待", assert: "断言", screenshot: "截图" },
    diagnostics: "页面错误", consoleErrors: "控制台错误", networkFailures: "失败的请求",
    noErrors: "没有控制台错误或失败的请求。", errorSummary: "{console} 个控制台错误 · {network} 个失败的请求",
    failedOnErrors: "页面报告了错误，因此判定为失败，即使每个步骤都通过。",
    blocked: "已阻止 {n} 个指向授权来源以外的请求，不计为页面错误。", stepErrors: "{n} 个新的页面错误",
  },
};

const viewports: Record<string, VerificationViewport> = {
  desktop: { width: 1280, height: 800 },
  mobile: { width: 390, height: 640, mobile: true },
};
const terminal = new Set<BrowserVerificationRoleStatus["phase"]>(["finished", "failed", "cancelled"]);

type PanelText = (typeof copy)["en"];
const errorSummary = (text: PanelText, value: { consoleErrors: number; networkFailures: number }) =>
  text.errorSummary.replace("{console}", String(value.consoleErrors)).replace("{network}", String(value.networkFailures));

// r3-missions: the page errors a run observed, grouped by kind.
function VerificationErrors({ text, diagnostics, steps }: { text: PanelText; diagnostics: VerificationDiagnostics; steps: boolean }) {
  const total = diagnostics.consoleErrors + diagnostics.networkFailures;
  return <section className="wb-browser-verification-errors" aria-label={text.diagnostics} data-errors={total}>
    <h3>{text.diagnostics}</h3>
    {total ? <p className="wb-error" role="status">{errorSummary(text, diagnostics)}{steps ? " · " + text.failedOnErrors : ""}</p>
      : <p role="status">{text.noErrors}</p>}
    {([["console", text.consoleErrors, diagnostics.console], ["network", text.networkFailures, diagnostics.network]] as const)
      .filter(([, , rows]) => rows.length).map(([kind, label, rows]) => <div key={kind} data-kind={kind}>
        <h4>{label} · {kind === "console" ? diagnostics.consoleErrors : diagnostics.networkFailures}</h4>
        <ul>{rows.map((row, index) => <li key={index}>
          <span>{row.status ? row.status + " · " : ""}{row.message}</span>{row.url ? <code>{row.url}</code> : null}
          {row.count > 1 ? <small> ×{row.count}</small> : null}
        </li>)}</ul>
      </div>)}
    {diagnostics.blocked ? <p>{text.blocked.replace("{n}", String(diagnostics.blocked))}</p> : null}
  </section>;
}
const modelKey = (model: BrowserVerificationModelChoice) => JSON.stringify([model.provider, model.modelId]);

export function WorkbenchBrowserVerification({ api, locale, scopeKey }: {
  api: BrowserVerificationDesktopApi;
  locale: Locale;
  scopeKey: string;
}) {
  return <BrowserVerificationPanel key={scopeKey} api={api} locale={locale} />;
}

function BrowserVerificationPanel({ api, locale }: { api: BrowserVerificationDesktopApi; locale: Locale }) {
  const text = copy[locale];
  const [address, setAddress] = useState("");
  const [instructions, setInstructions] = useState("");
  const [viewport, setViewport] = useState("desktop");
  const [models, setModels] = useState<BrowserVerificationModelChoice[]>();
  const [canRun, setCanRun] = useState(true);
  const [model, setModel] = useState("");
  const [thinking, setThinking] = useState<BrowserVerificationModelChoice["thinkingLevels"][number]>("off");
  const [role, setRole] = useState<BrowserVerificationRoleStatus | null>(null);
  const [reports, setReports] = useState<VerificationReport[]>();
  const [details, setDetails] = useState<Awaited<ReturnType<BrowserVerificationDesktopApi["read"]>>>();
  const [image, setImage] = useState<Awaited<ReturnType<BrowserVerificationDesktopApi["screenshot"]>>>();
  const [pending, setPending] = useState<"prepare" | "start" | "cancel">();
  const [notice, setNotice] = useState<"invalid" | "denied" | "error">();
  const isMounted = useRef(false);
  const inspections = useRef(0);
  const actions = useRef(0);
  const listings = useRef(0);
  const reads = useRef(0);
  const screenshots = useRef(0);

  useEffect(() => {
    isMounted.current = true;
    const inspect = async () => {
      const generation = ++inspections.current;
      try {
        const state = await api.inspect();
        if (!isMounted.current || generation !== inspections.current) return;
        setCanRun(state.canRun);
        setModels(state.models);
        setRole(state.role);
      } catch {
        if (isMounted.current && generation === inspections.current) setNotice("error");
      }
    };
    const unsubscribe = api.onChanged(() => { void inspect(); });
    void inspect();
    return () => {
      isMounted.current = false;
      inspections.current++;
      actions.current++;
      listings.current++;
      reads.current++;
      screenshots.current++;
      unsubscribe();
    };
  }, [api]);

  const selected = models?.find((choice) => modelKey(choice) === model);
  const level = selected?.thinkingLevels.includes(thinking) ? thinking : selected?.thinkingLevels[0];
  const active = Boolean(role && !terminal.has(role.phase));
  const editable = Boolean(models?.length && !pending && !active);
  const currentAction = (generation: number) => isMounted.current && actions.current === generation;

  const prepare = (event: FormEvent) => {
    event.preventDefault();
    if (!selected || !level || !editable) return;
    if (!address.trim() || !instructions.trim() || new TextEncoder().encode(instructions).length > 2400) {
      setNotice("invalid");
      return;
    }
    const { provider, modelId } = selected;
    const generation = ++actions.current;
    setPending("prepare");
    setNotice(undefined);
    void api.prepare({ url: address.trim(), instructions: instructions.trim(), viewport: viewports[viewport],
      locale, selection: { provider, modelId, thinkingLevel: level } }).then((result) => {
        if (!currentAction(generation)) return;
        inspections.current++;
        if ("cancelled" in result) setNotice("denied");
        else setRole(result);
      }, () => { if (currentAction(generation)) setNotice("error"); })
      .finally(() => { if (currentAction(generation)) setPending(undefined); });
  };

  const change = (action: "start" | "cancel") => {
    if (!role || pending === "cancel" || (action === "start" && (pending || role.phase !== "prepared"))) return;
    const generation = ++actions.current;
    setPending(action);
    setNotice(undefined);
    void api[action](role.id).then((status) => {
      if (!currentAction(generation)) return;
      inspections.current++;
      setRole(status);
    }, () => { if (currentAction(generation)) setNotice("error"); })
      .finally(() => { if (currentAction(generation)) setPending(undefined); });
  };

  const loadReports = () => {
    const generation = ++listings.current;
    void api.list().then((rows) => {
      if (isMounted.current && generation === listings.current) setReports(rows);
    }, () => { if (isMounted.current && generation === listings.current) setNotice("error"); });
  };

  const openReport = (id: string) => {
    const generation = ++reads.current;
    screenshots.current++;
    setImage(undefined);
    setDetails(undefined);
    void api.read(id).then((record) => {
      if (isMounted.current && generation === reads.current) setDetails(record);
    }, () => { if (isMounted.current && generation === reads.current) setNotice("error"); });
  };
  const openScreenshot = (id: string) => {
    const generation = ++screenshots.current;
    void api.screenshot(id).then((record) => {
      if (isMounted.current && generation === screenshots.current) setImage(record);
    }, () => { if (isMounted.current && generation === screenshots.current) setNotice("error"); });
  };

  return <section className="wb-browser-verification" aria-label={text.title}>
    {canRun ? <form onSubmit={prepare}>
      <label>{text.address}
        <input autoComplete="off" spellCheck={false} type="url" placeholder="http://127.0.0.1:5173/"
          maxLength={4096} value={address} disabled={!editable} onChange={(event) => setAddress(event.currentTarget.value)} />
      </label>
      <label>{text.instructions}
        <textarea rows={4} maxLength={2400} value={instructions} disabled={!editable}
          onChange={(event) => setInstructions(event.currentTarget.value)} />
      </label>
      <label>{text.model}
        <PaneSelect label={text.model} value={selected ? modelKey(selected) : ""} disabled={!editable} onChange={setModel}>
          <option value="">{text.chooseModel}</option>
          {models?.map((choice) => <option key={modelKey(choice)} value={modelKey(choice)}>{choice.label}</option>)}
        </PaneSelect>
      </label>
      <div className="wb-browser-verification-selects">
        <label>{text.thinking}
          <PaneSelect label={text.thinking} value={level ?? ""} disabled={!editable}
            onChange={(next) => setThinking(next as typeof thinking)}>
            {selected?.thinkingLevels.length ? selected.thinkingLevels.map((value) => <option key={value}>{value}</option>) : <option value="">—</option>}
          </PaneSelect>
        </label>
        <label>{text.viewport}
          <PaneSelect label={text.viewport} value={viewport} disabled={!editable} onChange={setViewport}>
            {Object.entries(viewports).map(([id, size]) => <option key={id} value={id}>
              {(id === "mobile" ? text.mobile : text.desktop) + " · " + size.width + " × " + size.height}
            </option>)}
          </PaneSelect>
        </label>
      </div>
      <p>{text.approval}</p>
      {models ? (models.length ? (!selected && editable ? <p role="status">{text.modelNeeded}</p> : null) : <p role="status">{text.noModels}</p>) : !notice ? <p role="status">{text.pending}</p> : null}
      <button className="wb-btn wb-btn--primary" type="submit" disabled={!editable || !selected}>{pending === "prepare" ? text.preparing : text.prepare}</button>
    </form> : <p role="status">{text.plan}</p>}
    {notice ? <p className={notice === "denied" ? "" : "wb-error"} role={notice === "denied" ? "status" : "alert"}>{text[notice]}</p> : null}
    {role ? <div className="wb-browser-verification-run">
      <div role="status"><strong>{text.phase[role.phase]}</strong> <code>{role.origin + role.startPath}</code></div>
      {role.phase === "prepared" ? <button className="wb-btn" type="button" disabled={Boolean(pending)} onClick={() => change("start")}>{text.start}</button> : null}
      {active ? <button className="wb-btn" type="button" disabled={pending === "cancel"} onClick={() => change("cancel")}>{text.stop}</button> : null}
      {role.issue ? <p className="wb-error" role="alert">{text.failure}</p> : null}
      {role.report ? <button className="wb-btn" type="button" onClick={() => openReport(role.report!.id)}>
        {text.read} · {text.result[role.report.result]}</button> : null}
    </div> : null}
    <section className="wb-browser-verification-run" aria-label={text.reports}>
      <button className="wb-btn" type="button" onClick={loadReports}>{reports ? text.refresh : text.reports}</button>
      {reports?.length ? <ul>{reports.map((report) => <li key={report.id}>
        <button className="wb-btn" type="button" onClick={() => openReport(report.id)}>
          {text.result[report.result]}{report.diagnostics && report.diagnostics.consoleErrors + report.diagnostics.networkFailures
            ? " · " + errorSummary(text, report.diagnostics) : ""} · {report.origin + report.startPath} · {new Date(report.createdAt).toLocaleString(locale)}
        </button>
      </li>)}</ul> : reports ? <p role="status">{text.empty}</p> : null}
    </section>
    {details ? <section className="wb-browser-verification-run" aria-label={text.read}>
      <strong>{text.result[details.report.result]} · {text.completed} {details.report.completedSteps}/{details.report.stepCount}</strong>
      <ol>{details.results.map((step) => <li key={step.index}>
        <div>{text.action[step.type]} · <code>{step.path}</code> · {step.passed ? text.result.passed : text.result.failed}
          {step.errors && step.errors.console + step.errors.network ? <small className="wb-error"> · {text.stepErrors.replace("{n}", String(step.errors.console + step.errors.network))}</small> : null}</div>
        {step.screenshot ? <button className="wb-btn" type="button" onClick={() => openScreenshot(step.screenshot!.id)}>{text.screenshot}</button> : null}
      </li>)}</ol>
      {details.diagnostics ? <VerificationErrors text={text} diagnostics={details.diagnostics}
        steps={details.report.result === "failed" && details.results.every((step) => step.passed)} /> : null}
      {image ? <figure>
        <img alt={text.image} src={image.dataUrl} />
        <button className="wb-btn" type="button" onClick={() => { screenshots.current++; setImage(undefined); }}>{text.closeImage}</button>
      </figure> : null}
    </section> : null}
  </section>;
}
