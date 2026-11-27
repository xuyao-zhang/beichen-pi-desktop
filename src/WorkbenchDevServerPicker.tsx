import { useEffect, useRef, useState } from "react";
import type { DevPreviewCandidate, WorkbenchDevDiscoveryApi } from "../electron/browser-discovery/contracts";
import type { Locale } from "./types";
import "./workbenchDevServerPicker.css";

const copy = {
  en: {
    title: "Local development servers", find: "Find local servers", searching: "Checking local servers…",
    empty: "No project declarations or verified workspace listeners found.",
    unavailable: "Local discovery is unavailable for this session.",
    declared: "Declared in package.json", owned: "Verified workspace process",
    unavailablePort: "HTTP did not respond", select: "Use address",
  },
  zh: {
    title: "本机开发服务器", find: "查找本机服务", searching: "正在检查本机服务…",
    empty: "未找到当前项目声明的端口或已核验的工作区监听进程。",
    unavailable: "此会话暂无法发现本机服务。",
    declared: "package.json 中已声明", owned: "已核验的工作区进程",
    unavailablePort: "HTTP 无响应", select: "使用地址",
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
    <button type="button" onClick={find} disabled={pending}>{pending ? text.searching : text.find}</button>
    {failed ? <p className="wb-error" role="alert">{text.unavailable}</p> : null}
    {result?.length === 0 ? <p role="status">{text.empty}</p> : null}
    {result?.length ? <ul>
      {result.map((candidate) => <li key={candidate.origin}>
        <div>
          <code>{candidate.origin}</code>
          <small>{candidate.source === "project" ? [text.declared, candidate.framework, candidate.script].join(" · ") :
            text.owned + " · " + (candidate.state === "responded" ? "HTTP " + candidate.statusCode : text.unavailablePort)}</small>
        </div>
        <button type="button" aria-label={text.select + " " + candidate.origin} onClick={() => onSelect(candidate.url)}>{text.select}</button>
      </li>)}
    </ul> : null}
  </section>;
}
