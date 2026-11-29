import type { Locale } from "./types";
import { paneTitles } from "./shell/paneTitles.ts";

const labels = {
  en: {
    title: paneTitles.en.browser, verificationTitle: paneTitles.en.browserVerification, address: "Loopback address", open: "Open preview", navigate: "Go to address",
    close: "Close preview", authorize: "Opening an address approves its origin for this preview.",
    empty: "Open a local development URL to preview it here.", loading: "Loading preview…", fit: "Fit viewport to pane",
    viewport: "Viewport size", record: "Record actions", stopRecord: "Save recording", capture: "Capture screenshot",
    captureCheck: "Add screenshot check", replay: "Replay in a fresh browser context", cancelReplay: "Cancel replay",
    recording: "Recording", screenshot: "Screenshot", verification: "Verification", steps: "Actions",
    passed: "Passed", failed: "Failed", cancelled: "Cancelled", diagnostics: "Diagnostics", pageErrors: "page errors", artifacts: "Verification artifacts",
    blocked: "Blocked", console: "Console", network: "Network", showFile: "Show artifact file",
    recordingLimit: "The recording reached its action limit.", replaying: "Replaying", cancelling: "Cancelling replay…",
    focus: "Focus preview", inspect: "Inspect actions", hideActions: "Hide actions",
    action: { click: "Click", input: "Type", navigate: "Navigate", viewport: "Viewport", scroll: "Scroll", screenshot: "Screenshot check" },
  },
  zh: {
    title: paneTitles.zh.browser, verificationTitle: paneTitles.zh.browserVerification, address: "本机环回地址", open: "打开预览", navigate: "转到地址",
    close: "关闭预览", authorize: "打开地址即授权此预览访问该来源。",
    empty: "打开本机开发地址，在此预览。", loading: "正在载入预览…", fit: "视口适应面板",
    viewport: "视口大小", record: "录制操作", stopRecord: "保存录制", capture: "截取画面",
    captureCheck: "加入截图断言", replay: "在全新浏览器上下文中回放", cancelReplay: "取消回放",
    recording: "录制", screenshot: "截图", verification: "验收记录", steps: "操作",
    passed: "通过", failed: "失败", cancelled: "已取消", diagnostics: "诊断", pageErrors: "个页面错误", artifacts: "验收产物",
    blocked: "已拦截", console: "控制台", network: "网络", showFile: "显示产物文件",
    recordingLimit: "录制已达到操作数量上限。", replaying: "正在回放", cancelling: "正在取消回放…",
    focus: "聚焦预览", inspect: "查看操作", hideActions: "隐藏操作",
    action: { click: "点击", input: "输入", navigate: "导航", viewport: "视口", scroll: "滚动", screenshot: "截图断言" },
  },
};

export const browserText = (locale: Locale) => labels[locale];
