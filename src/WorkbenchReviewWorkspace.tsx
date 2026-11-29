import { lazy, Suspense, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { WorkbenchDiff } from "./WorkbenchDiff";
import type { ReviewCopy } from "./reviewCopy";
import type { WorkspaceDiffFocus } from "./reviewTypes";
import type { Locale, ModelInfo } from "./types";
import { codeReviewCopy } from "./workbenchCodeReviewCopy";
import type { CodeReviewDesktopApi, CodeReviewPanelIntent, CodeReviewSource } from "./workbenchCodeReviewTypes";
import type { CodeReviewStart } from "../electron/code-review/contracts";

const CodeReviewPanel = lazy(() => import("./WorkbenchCodeReviewPanel").then((module) => ({ default: module.WorkbenchCodeReviewPanel })));

type ReviewTab = "changes" | "review";

export interface WorkbenchReviewWorkspaceProps {
  cwd: string;
  /** Changes whenever the Pi session or workspace changes, which resets the Code Review history. */
  scopeKey: string;
  active: boolean;
  busy: boolean;
  revision: number;
  text: ReviewCopy;
  locale: Locale;
  codeReview?: CodeReviewDesktopApi;
  models: ModelInfo[];
  currentModel?: CodeReviewStart["model"];
  allowedThinkingLevels?: readonly string[];
  intent?: CodeReviewPanelIntent;
  onChanged: () => void;
  onReview: (text: string) => void;
}

/** The Changes inspector: the live Git Diff and the independent Code Review Reviewer side by side as two tabs. */
export function WorkbenchReviewWorkspace({ cwd, scopeKey, active, busy, revision, text, locale, codeReview, models, currentModel,
  allowedThinkingLevels, intent, onChanged, onReview }: WorkbenchReviewWorkspaceProps) {
  const copy = codeReviewCopy(locale);
  const [tab, setTab] = useState<ReviewTab>("changes");
  const [reviewMounted, setReviewMounted] = useState(false);
  const [focus, setFocus] = useState<WorkspaceDiffFocus>();
  const seenIntent = useRef<string | undefined>(undefined);
  const tabs = useRef<Record<ReviewTab, HTMLButtonElement | null>>({ changes: null, review: null });

  useEffect(() => {
    if (!intent || intent.requestId === seenIntent.current || !codeReview) return;
    seenIntent.current = intent.requestId;
    setReviewMounted(true);
    setTab("review");
  }, [codeReview, intent]);

  const select = (next: ReviewTab, moveFocus = false) => {
    if (next === "review") setReviewMounted(true);
    setTab(next);
    if (moveFocus) requestAnimationFrame(() => tabs.current[next]?.focus());
  };
  const onTabKey = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    select(event.key === "Home" ? "changes" : event.key === "End" ? "review" : tab === "changes" ? "review" : "changes", true);
  };
  const openSource = (source: CodeReviewSource) => {
    setFocus({ requestId: crypto.randomUUID(), path: source.path, staged: source.staged, revision: source.revision,
      ...(source.line !== undefined ? { hunkId: source.hunkId, side: source.side, line: source.line, quote: source.quote } : {}) });
    select("changes");
  };

  const diff = <WorkbenchDiff cwd={cwd} active={active && tab === "changes"} busy={busy} revision={revision} text={text}
    locale={locale} focus={focus} onChanged={onChanged} onReview={onReview} />;
  if (!codeReview) return diff;
  return (
    <div className="wb-review-workspace">
      <div className="wb-tabs wb-review-tabs" role="tablist" aria-label={text.changes}>
        {(["changes", "review"] as const).map((name) => (
          <button key={name} type="button" role="tab" className="wb-tab" id={`wb-review-tab-${name}`} aria-controls={`wb-review-panel-${name}`}
            aria-selected={tab === name} tabIndex={tab === name ? 0 : -1} ref={(element) => { tabs.current[name] = element; }}
            onKeyDown={onTabKey} onClick={() => select(name)}>
            {name === "changes" ? text.changes : copy.title}
          </button>
        ))}
      </div>
      <div className="wb-review-tabpanel" role="tabpanel" id="wb-review-panel-changes" aria-labelledby="wb-review-tab-changes" hidden={tab !== "changes"}>
        {diff}
      </div>
      <div className="wb-review-tabpanel" role="tabpanel" id="wb-review-panel-review" aria-labelledby="wb-review-tab-review" hidden={tab !== "review"}>
        {reviewMounted ? <Suspense fallback={<p className="wb-empty">{text.loading}</p>}>
          <CodeReviewPanel scopeKey={scopeKey} locale={locale} api={codeReview} models={models} currentModel={currentModel}
            allowedThinkingLevels={allowedThinkingLevels} intent={intent} onOpenSource={openSource} />
        </Suspense> : null}
      </div>
    </div>
  );
}
