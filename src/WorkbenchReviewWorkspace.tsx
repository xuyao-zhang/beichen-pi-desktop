import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { ArrowLeft } from "lucide-react";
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

  useEffect(() => {
    if (!intent || intent.requestId === seenIntent.current || !codeReview) return;
    seenIntent.current = intent.requestId;
    setReviewMounted(true);
    setTab("review");
  }, [codeReview, intent]);

  const select = (next: ReviewTab) => {
    if (next === "review") setReviewMounted(true);
    setTab(next);
  };
  const openSource = (source: CodeReviewSource) => {
    setFocus({ requestId: crypto.randomUUID(), path: source.path, staged: source.staged, revision: source.revision,
      ...(source.line !== undefined ? { hunkId: source.hunkId, side: source.side, line: source.line, quote: source.quote } : {}) });
    select("changes");
  };

  const diff = <WorkbenchDiff cwd={cwd} active={active && tab === "changes"} busy={busy} revision={revision} text={text}
    locale={locale} focus={focus} onChanged={onChanged} onReview={onReview}
    reviewEntry={codeReview ? { label: copy.title, open: () => select("review") } : undefined} />;
  if (!codeReview) return diff;
  return (
    <div className="wb-review-workspace">
      {/* Code review is one entry in the Changes ⋯ menu; inside it a single row leads back. */}
      {tab === "review" ? <div className="wb-review-back">
        <button type="button" className="wb-btn wb-btn--ghost wb-btn--sm" onClick={() => select("changes")}><ArrowLeft size={14} aria-hidden="true" />{text.changes}</button>
        <strong>{copy.title}</strong>
      </div> : null}
      <div className="wb-review-tabpanel" id="wb-review-panel-changes" hidden={tab !== "changes"}>
        {diff}
      </div>
      <div className="wb-review-tabpanel" id="wb-review-panel-review" hidden={tab !== "review"}>
        {reviewMounted ? <Suspense fallback={<p className="wb-empty">{text.loading}</p>}>
          <CodeReviewPanel scopeKey={scopeKey} locale={locale} api={codeReview} models={models} currentModel={currentModel}
            allowedThinkingLevels={allowedThinkingLevels} intent={intent} onOpenSource={openSource} />
        </Suspense> : null}
      </div>
    </div>
  );
}
