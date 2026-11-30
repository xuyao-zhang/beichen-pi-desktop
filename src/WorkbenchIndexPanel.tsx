import { useEffect, useRef, useState } from "react";
import { PaneSelect } from "./design/MenuSelect";
import { RefreshCw, Search } from "lucide-react";
import type { IndexHit, IndexLocation, IndexStatus, IndexTextResult } from "../electron/indexing/contracts";
import type { Locale } from "./types";
import { workspaceIndexTitle, type WorkspaceIndexApi } from "./workspaceIndexApi";
import { WorkbenchIconButton } from "./WorkbenchControls";
import "./workbenchIndex.css";

const words = {
  en: {
    refresh: "Refresh index", loading: "Indexing workspace…", watching: "Watching files", symbols: "Symbols",
    text: "Text", mode: "Search mode", search: "Search workspace", none: "No matches", definitions: "Definitions", references: "References",
    unavailable: "Workspace search is unavailable.", ripgrep: "Text search requires ripgrep in a trusted system directory.",
    fileCount: (count: number) => `${count} indexed entries`, limited: "The results reached the display limit.",
  },
  zh: {
    refresh: "刷新索引", loading: "正在索引工作区…", watching: "正在监听文件", symbols: "符号",
    text: "文本", mode: "搜索方式", search: "搜索工作区", none: "没有匹配项", definitions: "定义", references: "引用",
    unavailable: "工作区搜索不可用。", ripgrep: "文件文本搜索需要受信任系统目录中的 ripgrep。",
    fileCount: (count: number) => `已索引 ${count} 项`, limited: "结果已达到显示上限。",
  },
};

type SymbolHit = Extract<IndexHit, { kind: "symbol" }>;
type BranchHit = Extract<IndexHit, { kind: "branch" }>;
type TextMatch = IndexTextResult["matches"][number];
type Result = { kind: "symbols"; items: SymbolHit[] } | { kind: "text"; items: TextMatch[] } |
  { kind: "definitions" | "references"; items: IndexLocation[] };

export function WorkbenchIndexPanel({ api, locale, branch, onOpen }: {
  api: WorkspaceIndexApi;
  locale: Locale;
  branch?: BranchHit;
  onOpen: (location: { path: string; line: number; column: number; length: number; expectedText?: string }) => void;
}) {
  const text = words[locale];
  const [status, setStatus] = useState<IndexStatus | null>(null);
  const [mode, setMode] = useState<"symbols" | "text">("symbols");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Result | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [querying, setQuerying] = useState(false);
  const [error, setError] = useState(false);
  const sequence = useRef(0);

  useEffect(() => {
    let current = true;
    const reload = () => {
      void api.status().then((next) => { if (current) setStatus(next); }, () => { if (current) setError(true); });
    };
    reload();
    const unsubscribe = api.onChange(reload);
    return () => { current = false; unsubscribe(); sequence.current++; };
  }, [api]);

  async function queryIndex(run: () => Promise<{ result: Result; truncated: boolean }>) {
    const request = ++sequence.current;
    setQuerying(true);
    setError(false);
    try {
      const found = await run();
      if (request !== sequence.current) return;
      setResults(found.result);
      setTruncated(found.truncated);
    } catch {
      if (request === sequence.current) setError(true);
    } finally {
      if (request === sequence.current) setQuerying(false);
    }
  }

  function related(symbol: SymbolHit, kind: "definitions" | "references") {
    return queryIndex(async () => {
      const { locations, truncated } = await api[kind]({ path: symbol.path, line: symbol.line, column: symbol.column });
      return { result: { kind, items: locations }, truncated };
    });
  }

  const title = workspaceIndexTitle(locale);
  return <section className="wb-review-panel wb-index-panel" aria-label={title}>
    <div className="wb-review-toolbar">
      <strong>{title}</strong>
      <WorkbenchIconButton label={text.refresh} onClick={() => {
        setError(false);
        void api.refresh().then(setStatus, () => setError(true));
      }}><RefreshCw size={14} /></WorkbenchIconButton>
    </div>
    {status ? <p className="wb-index-status">{text.fileCount(status.stats.found)}{status.watching ? ` · ${text.watching}` : ""}</p>
      : <p className="wb-empty" role="status">{text.loading}</p>}
    {branch ? <div className="wb-index-branch"><strong>{branch.label}</strong><code>{branch.ref}</code><code>{branch.commit}</code></div> : null}
    <form className="wb-index-search" onSubmit={(event) => {
      event.preventDefault();
      if (!query.trim() || querying) return;
      void queryIndex(async () => {
        if (mode === "text") {
          const found = await api.text({ query, limit: 36, ignoreCase: true });
          return { result: { kind: "text", items: found.matches }, truncated: found.truncated };
        }
        const found = await api.search({ query, kinds: ["symbol"], limit: 36 });
        return { result: { kind: "symbols", items: found.hits.filter((item): item is SymbolHit => item.kind === "symbol") }, truncated: found.truncated };
      });
    }}>
      <PaneSelect label={text.mode} value={mode} onChange={(next) => setMode(next as typeof mode)}>
        <option value="symbols">{text.symbols}</option><option value="text" disabled={!status?.ripgrep}>{text.text}</option>
      </PaneSelect>
      <input aria-label={text.search} type="search" value={query} maxLength={150} onChange={(event) => setQuery(event.currentTarget.value)} />
      <button type="submit" aria-label={text.search} disabled={querying || !query.trim() || (mode === "text" && !status?.ripgrep)}>
        <Search size={15} />
      </button>
    </form>
    {status && !status.ripgrep ? <p className="wb-index-status">{text.ripgrep}</p> : null}
    {error || status?.issue ? <p className="wb-error" role="alert">{text.unavailable}</p> : null}
    {results && !results.items.length ? <p className="wb-empty">{text.none}</p> : null}
    {results?.items.length ? <section aria-label={text[results.kind]} className="wb-index-results">
      <ol>{results.items.map((item, position) => <li key={position}>
        <button type="button" className="wb-index-open" onClick={() => onOpen({
          ...item, length: "label" in item ? item.label.length : item.length, expectedText: "label" in item ? item.label : undefined,
        })}>
          {"label" in item ? <strong>{item.label}</strong> : null}
          <code>{item.path}:{item.line}:{item.column}</code>
        </button>
        {"preview" in item ? <span>{item.preview}</span> : null}
        {"symbolKind" in item ? <div className="wb-review-actions">
          <button type="button" onClick={() => void related(item, "definitions")}>{text.definitions}</button>
          <button type="button" onClick={() => void related(item, "references")}>{text.references}</button>
        </div> : null}
      </li>)}</ol>
    </section> : null}
    {truncated ? <p className="wb-index-status">{text.limited}</p> : null}
  </section>;
}
