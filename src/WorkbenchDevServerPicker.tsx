import { useEffect, useRef, useState } from "react";
import { RefreshCw, Search } from "lucide-react";
import type { DevPreviewCandidate, WorkbenchDevDiscoveryApi } from "../electron/browser-discovery/contracts";
import type { Locale } from "./types";
import "./workbenchDevServerPicker.css";

const copy = {
  en: {
    title: "Local development servers", find: "Find local servers", searching: "Checking local servers…",
    empty: "No project declarations or verified workspace listeners found.",
    unavailable: "Local discovery is unavailable for this session.", retry: "Try again",
    declared: "Declared in package.json", owned: "Verified workspace process",
    unavailablePort: "HTTP did not respond", select: "Use address",
    hint: "Choosing a server fills the address. Open preview approves its origin.",
    found: (count: number) => count === 1 ? "1 local server found." : `${count} local servers found.`,
  },
  zh: {
    title: "本机开发服务器", find: "查找本机服务", searching: "正在检查本机服务…",
    empty: "未找到当前项目声明的端口或已核验的工作区监听进程。",
    unavailable: "此会话暂无法发现本机服务。", retry: "重试",
    declared: "package.json 中已声明", owned: "已核验的工作区进程",
    unavailablePort: "HTTP 无响应", select: "使用地址",
    hint: "选择服务只会填入地址，点击“打开预览”后才授权该来源。",
    found: (count: number) => `找到 ${count} 个本机服务。`,
  },
};

export function WorkbenchDevServerPicker({ api, scopeKey, locale, onSelect }: {
  api: WorkbenchDevDiscoveryApi;
  scopeKey: string;
  locale: Locale;
  onSelect(url: string): void;
}) {
  return <DevServerPicker key={scopeKey} api={api} locale={locale} onSelect={onSelect} />;
}

function DevServerPicker({ api, locale, onSelect }: {
  api: WorkbenchDevDiscoveryApi;
  locale: Locale;
  onSelect(url: string): void;
}) {
  const text = copy[locale];
  const [result, setResult] = useState<DevPreviewCandidate[]>();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const request = useRef(0);
  useEffect(() => () => { request.current++; }, [api]);

  const find = () => {
    if (pending) return;
    const generation = ++request.current;
    setPending(true);
    setFailed(false);
    setResult(undefined);
    void api.list().then((candidates) => {
      if (generation === request.current) setResult(candidates);
    }, () => {
      if (generation === request.current) setFailed(true);
    }).finally(() => {
      if (generation === request.current) setPending(false);
    });
  };

  return <section className="wb-dev-server-picker" aria-label={text.title} aria-busy={pending}>
    <div className="wb-dev-server-row">
      <button className="wb-btn" type="button" onClick={find} disabled={pending}>
        {pending ? <RefreshCw size={13} aria-hidden="true" className="wb-dev-server-spin" /> : <Search size={13} aria-hidden="true" />}
        {pending ? text.searching : text.find}
      </button>
      {result?.length ? <small>{text.hint}</small> : null}
    </div>
    {failed ? <p className="wb-error" role="alert">{text.unavailable}
      <button className="wb-btn" type="button" onClick={find}>{text.retry}</button></p> : null}
    <p className="wb-dev-server-status" role="status">{pending ? text.searching : result ? result.length ? text.found(result.length) : text.empty : ""}</p>
    {result?.length ? <ul>
      {result.map((candidate) => <li key={candidate.origin}>
        <div>
          <code>{candidate.origin}</code>
          <small>{candidate.source === "project" ? [text.declared, candidate.framework, candidate.script].join(" · ") :
            text.owned + " · " + (candidate.state === "responded" ? "HTTP " + candidate.statusCode : text.unavailablePort)}</small>
        </div>
        <button className="wb-btn" type="button" aria-label={text.select + " " + candidate.origin} onClick={() => {
          setResult(undefined);
          onSelect(candidate.url);
        }}>{text.select}</button>
      </li>)}
    </ul> : null}
  </section>;
}
