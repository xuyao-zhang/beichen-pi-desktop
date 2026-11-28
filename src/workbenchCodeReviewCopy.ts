const en = {
  title: "Code Review", refresh: "Refresh reviews", source: "Diff to capture", paths: "Limit to files",
  pathHint: "One changed path per line", capture: "Capture Diff", history: "Captured reviews",
  all: "Staged and unstaged", staged: "Staged", unstaged: "Unstaged", load: "Loading reviews…",
  empty: "Capture the changes you want to review.", start: "Start review", stop: "Cancel review",
  focus: "Review focus", focusHint: "Optional areas to check", useCurrent: "Current model", model: "Reviewer model",
  thinking: "Thinking level", changes: "Captured changes", skipped: "Excluded changes", findings: "Findings",
  noneRecorded: "No findings recorded.", attach: "Add as line comment", attached: "Added to Diff",
  draft: "Captured", starting: "Preparing", active: "Queued or running", cancelling: "Cancelling",
  completed: "Completed", failed: "Failed", cancelled: "Cancelled",
  critical: "Critical", high: "High", medium: "Medium", low: "Low",
  protected: "Private path", conflicted: "Unresolved conflict", binary: "Binary", truncated: "Diff too large", no_lines: "No text lines",
  privatePath: "Private file", sourceBranch: "Detached HEAD", renamedFrom: "Renamed from", hunks: "{n} hunks", hunk: "1 hunk",
  issues: {
    source_changed: "The Diff changed. Capture it again to review or open the current lines.",
    no_reviewable_changes: "The selection has no text Diff to review.", git_required: "Open a Git workspace to review changes.",
    selection_invalid: "Check the staged or unstaged selection and its file paths.", path_unavailable: "A selected path is unavailable.",
    snapshot_limit: "The selected Diff is too large. Capture fewer files.", too_many_changes: "Select fewer changed files and try again.",
    options_invalid: "Check the reviewer model, thinking level and focus text.", start_unavailable: "This capture has already been used.",
    follow_up_busy: "The line comment is being saved.", finding_stale: "This finding’s revision has changed.",
    scope_unavailable: "Choose the original Code session to see its reviews.",
    dispatch_failed: "The native reviewer could not start. Capture the Diff again to retry.",
    start_interrupted: "The app closed before the reviewer started. Capture the Diff again to retry.",
    worker_failed: "The native reviewer stopped with an error.",
    native_unavailable: "The native reviewer is unavailable.", cancel_unavailable: "The review is no longer waiting or running.",
  },
  failure: "Code Review could not complete this action.",
};

const zh: typeof en = {
  title: "代码审查", refresh: "刷新审查", source: "捕获范围", paths: "指定文件",
  pathHint: "每行一个已变更的路径", capture: "捕获差异", history: "审查记录",
  all: "已暂存及未暂存", staged: "已暂存", unstaged: "未暂存", load: "正在加载审查…",
  empty: "选择要审查的变更并捕获差异。", start: "开始审查", stop: "取消审查",
  focus: "审查重点", focusHint: "可选，填写需要重点检查的内容", useCurrent: "当前模型", model: "审查模型",
  thinking: "推理等级", changes: "已捕获的变更", skipped: "排除的变更", findings: "审查发现",
  noneRecorded: "暂无已记录的发现。", attach: "添加为行评论", attached: "已添加到差异",
  draft: "已捕获", starting: "准备中", active: "排队或运行中", cancelling: "取消中",
  completed: "已完成", failed: "失败", cancelled: "已取消",
  critical: "严重", high: "高", medium: "中", low: "低",
  protected: "私有路径", conflicted: "未解决的冲突", binary: "二进制", truncated: "差异过大", no_lines: "无文本行",
  privatePath: "私有文件", sourceBranch: "游离 HEAD", renamedFrom: "重命名前", hunks: "{n} 个改动块", hunk: "1 个改动块",
  issues: {
    source_changed: "差异已变化。重新捕获以审查当前内容或定位现有行。",
    no_reviewable_changes: "所选范围内没有可审查的文本差异。", git_required: "请在 Git 工作区中审查变更。",
    selection_invalid: "请检查暂存状态和输入的文件路径。", path_unavailable: "所选路径无法使用。",
    snapshot_limit: "所选差异过大，请缩小文件范围。", too_many_changes: "请减少选中的变更文件。",
    options_invalid: "请检查审查模型、推理等级和重点说明。", start_unavailable: "这份捕获记录已经用于审查。",
    follow_up_busy: "正在保存行评论。", finding_stale: "该发现所对应的版本已变化。",
    scope_unavailable: "请切回原 Code 会话以查看审查。",
    dispatch_failed: "原生审查任务未能启动。如需重试，请重新捕获差异。",
    start_interrupted: "应用在审查任务启动前退出。如需重试，请重新捕获差异。",
    worker_failed: "原生审查任务因错误停止。",
    native_unavailable: "原生审查功能当前不可用。", cancel_unavailable: "该审查已结束。",
  },
  failure: "未能完成代码审查操作。",
};

export const codeReviewCopy = (locale: "zh" | "en") => locale === "zh" ? zh : en;
export type CodeReviewCopy = typeof en;

export function codeReviewIssue(copy: CodeReviewCopy, failure: unknown) {
  const message = failure instanceof Error ? failure.message : typeof failure === "string" ? failure : "";
  const keys = message.match(/code_review_[a-z_]+/g)?.map((item) => item.slice("code_review_".length));
  const key = keys?.reverse().find((item) => Object.hasOwn(copy.issues, item));
  return key ? copy.issues[key as keyof typeof copy.issues] : copy.failure;
}
