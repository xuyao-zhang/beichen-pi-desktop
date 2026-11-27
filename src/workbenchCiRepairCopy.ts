const en = {
  title: "Repair failed checks", failedChecks: "Select the failed checks", review: "Preview CI evidence",
  collect: "Fetch approved annotations", evidence: "CI evidence", evidenceHistory: "Saved CI evidence",
  chooseEvidence: "Open an evidence record", sha: "Failed commit", sourceRef: "Source branch",
  noAnchors: "The selected checks returned no valid source annotations.",
  discarded: (count: number) => count === 1 ? "One annotation had an unverifiable path or line." :
    count + " annotations had unverifiable paths or lines.",
  source: "Committed source", closeSource: "Close source", writeScope: "Files the executor may change",
  pathHint: "One workspace-relative path per line", focus: "Repair focus", optional: "Optional",
  repairDraft: "Create repair workflow draft", approve: "Approve repair workflow", start: "Start repair workflow",
  cancel: "Cancel repair workflow", open: "Open in Workflows",
  role: { executor: "Executor", reviewer: "Reviewer", planner: "Planner" },
  workflow: {
    draft: "Draft", approved: "Approved", starting: "Preparing", active: "Dispatched", awaiting_input: "Waiting for input",
    cancelling: "Cancelling", cancelled: "Cancelled", failed: "Failed", succeeded: "Succeeded", paused_for_decision: "Paused for a decision",
  },
  native: {
    queued: "Queued", starting: "Starting", running: "Running", awaiting_input: "Waiting for input",
    cancelling: "Cancelling", completed: "Completed", failed: "Failed", cancelled: "Cancelled", blocked: "Blocked", interrupted: "Interrupted",
  },
};

const zh: typeof en = {
  title: "修复失败检查", failedChecks: "选择失败的检查", review: "预览 CI 证据",
  collect: "读取已批准的注释", evidence: "CI 证据", evidenceHistory: "已保存的 CI 证据",
  chooseEvidence: "打开证据记录", sha: "失败提交", sourceRef: "来源分支",
  noAnchors: "所选检查没有返回可验证的源码注释。",
  discarded: (count) => "已排除 " + count + " 条无法核实路径或行号的注释。",
  source: "已提交的源码", closeSource: "关闭源码", writeScope: "执行者可改动的文件",
  pathHint: "每行一个相对工作区的路径", focus: "修复重点", optional: "可选",
  repairDraft: "创建修复工作流草稿", approve: "批准修复工作流", start: "启动修复工作流",
  cancel: "取消修复工作流", open: "在工作流中打开",
  role: { executor: "执行者", reviewer: "审查者", planner: "规划者" },
  workflow: {
    draft: "草稿", approved: "已批准", starting: "准备中", active: "已派发", awaiting_input: "等待输入",
    cancelling: "取消中", cancelled: "已取消", failed: "失败", succeeded: "成功", paused_for_decision: "等待决定",
  },
  native: {
    queued: "已排队", starting: "启动中", running: "运行中", awaiting_input: "等待输入",
    cancelling: "取消中", completed: "已完成", failed: "失败", cancelled: "已取消", blocked: "已阻止", interrupted: "已中断",
  },
};

export const ciRepairCopy = (locale: "zh" | "en") => locale === "zh" ? zh : en;
