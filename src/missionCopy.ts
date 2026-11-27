import type { Locale } from "./types";

const strings = {
  en: {
    plans: "Missions", newPlan: "New mission", none: "No missions in this workspace.", selectPlan: "Mission plan",
    create: "Save mission draft", title: "Mission title", taskTitle: "Task title", instructions: "Task instructions",
    task: "Task", tasks: "Tasks", role: "Worker role", model: "Model", inherited: "Selected model",
    thinking: "Thinking level", checkout: "Checkout key", dependencies: "Waits for",
    checkoutHelp: "Tasks using the same key share a checkout. Distinct keys use isolated worktrees.",
    planner: "Planner", executor: "Executor", reviewer: "Reviewer",
    add: "Add task", remove: "Remove task", close: "Close", start: "Start mission", cancel: "Cancel mission",
    stopTask: "Cancel task", openTask: "Open saved session", waitingInputs: "Waiting for a response",
    waiting: "Waiting", approve: "Allow once", deny: "Deny", submit: "Send response", dismissRequest: "Cancel request",
    response: "Response", responseSent: "Response submitted to the worker.", reviewApproval: "Review request",
    fields: "Enter a mission title and valid tasks with instructions and checkout keys.",
    cycle: "Task dependencies form a cycle.", dependency: "A selected prerequisite is missing.",
    draft: "Draft", preparing: "Preparing", active: "Started", cancelled: "Cancelled",
    queued: "Queued", starting: "Starting", running: "Running", awaiting_input: "Needs input", cancelling: "Cancelling",
    completed: "Completed", failed: "Failed", blocked: "Blocked", interrupted: "Interrupted", refresh: "Refresh",
  },
  zh: {
    plans: "任务计划", newPlan: "新建计划", none: "此工作区没有任务计划。", selectPlan: "任务计划",
    create: "保存计划草稿", title: "计划标题", taskTitle: "任务标题", instructions: "任务指令",
    task: "任务", tasks: "个任务", role: "执行角色", model: "模型", inherited: "当前选定模型",
    thinking: "思考强度", checkout: "工作树键", dependencies: "等待前置任务",
    checkoutHelp: "相同工作树键共享检出目录。不同键使用隔离的工作树。",
    planner: "规划", executor: "执行", reviewer: "审查",
    add: "添加任务", remove: "移除任务", close: "关闭", start: "开始计划", cancel: "取消计划",
    stopTask: "取消任务", openTask: "打开已保存会话", waitingInputs: "等待回复",
    waiting: "等待", approve: "仅允许一次", deny: "拒绝", submit: "发送回复", dismissRequest: "取消请求",
    response: "回复", responseSent: "已向执行进程提交回复。", reviewApproval: "查看请求",
    fields: "请填写计划标题，以及有效的任务指令和工作树键。",
    cycle: "任务依赖存在循环。", dependency: "所选的前置任务已不存在。",
    draft: "草稿", preparing: "正在准备", active: "已启动", cancelled: "已取消",
    queued: "排队中", starting: "正在启动", running: "执行中", awaiting_input: "等待输入", cancelling: "正在取消",
    completed: "已完成", failed: "失败", blocked: "已阻塞", interrupted: "已中断", refresh: "刷新",
  },
} satisfies Record<Locale, Record<string, string>>;

export const missionText = (locale: Locale) => strings[locale];
export type MissionText = ReturnType<typeof missionText>;
