import { useEffect, useRef } from "react";
import { FileCode, Folder, GitBranch, MessageSquare, Regex } from "lucide-react";
import type { IndexHit } from "../electron/indexing/contracts";
import { KeyHints } from "./design/KeyHints.tsx";
import type { Locale } from "./types";
import { verifiedReferences, type WorkbenchMentionDraft, type WorkbenchReference } from "./workbenchMentionState";
import type { WorkbenchMentionController } from "./WorkbenchMentions";
import "./workbenchMentions.css";

// The @ popup and the reference chips load on first use (their icons stay out of the entry bundle).
const labels = {
  zh: { popup: "引用项目内容", empty: "没有匹配的引用。", unavailable: "无法读取项目引用。",
    loading: "正在查找…", files: "文件", symbols: "符号", branches: "分支", sessions: "会话", sources: "引用来源",
    hint: "↑↓ 选择 · ↵ 插入 · Tab 补全 · Esc 关闭" },
  en: { popup: "Project references", empty: "No references found.", unavailable: "References are unavailable.",
    loading: "Searching…", files: "Files", symbols: "Symbols", branches: "Branches", sessions: "Sessions", sources: "Referenced sources",
    hint: "↑↓ Select · ↵ Insert · Tab Complete · Esc Close" },
};

function detail(target: IndexHit, locale: Locale) {
  if (target.kind === "symbol") return target.path + ":" + target.line + ":" + target.column;
  if (target.kind === "file" || target.kind === "directory") return target.path === target.label ? "" : target.path;
  if (target.kind === "branch") return target.ref;
  if (target.kind === "session" && target.updatedAt) {
    return new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en-US", { month: "short", day: "numeric" }).format(target.updatedAt);
  }
  return "";
}

function Icon({ kind }: { kind: IndexHit["kind"] }) {
  const Glyph = kind === "branch" ? GitBranch : kind === "symbol" ? Regex
    : kind === "directory" ? Folder : kind === "session" ? MessageSquare : FileCode;
  return <Glyph size={14} aria-hidden="true" />;
}

export function WorkbenchMentions({ controller, locale }: { controller: WorkbenchMentionController; locale: Locale }) {
  const selected = useRef<HTMLDivElement>(null);
  const { id, open, result } = controller;
  const copy = labels[locale];
  useEffect(() => { selected.current?.scrollIntoView({ block: "nearest" }); }, [result?.selected, result?.key]);
  if (!open) return null;
  return <aside className="wb-mention-popup">
    <div role="listbox" id={id} aria-label={copy.popup} aria-busy={!result} className="wb-mention-options">
      {result?.hits.map((target, index) => {
        const active = result.selected === index;
        return <div key={index} id={id + "-" + index} role="option" aria-selected={active}
          ref={active ? selected : undefined}
          onPointerDown={(event) => { event.preventDefault(); }}
          onClick={() => controller.choose(index)}>
          <Icon kind={target.kind} />
          <span><strong>{target.label}</strong>{detail(target, locale) ? <small>{detail(target, locale)}</small> : null}</span>
        </div>;
      })}
    </div>
    {result?.hits.length ? <p className="wb-mention-hint" aria-hidden="true"><KeyHints text={copy.hint} /></p>
      : <p role="status">{result?.outcome === "failed" ? copy.unavailable : result ? copy.empty : copy.loading}</p>}
  </aside>;
}

export function WorkbenchReferenceChips({ draft, scopeKey, locale, onOpen }: {
  draft: WorkbenchMentionDraft;
  scopeKey: string;
  locale: Locale;
  onOpen: (target: IndexHit, scopeKey: string) => void | Promise<void>;
}) {
  const references: WorkbenchReference[] = verifiedReferences(draft, scopeKey);
  if (!references.length) return null;
  return <div className="wb-reference-chips" aria-label={labels[locale].sources}>
    {references.map(({ id, target }) => <button type="button" key={id} title={detail(target, locale) || target.label}
      onClick={() => void onOpen(target, scopeKey)}>
      <Icon kind={target.kind} /><span>{target.label}</span>
    </button>)}
  </div>;
}
