import type { Locale } from "../types.ts";

/**
 * The few pane and view labels the shell needs at first paint. The larger copy modules (rewind, browser,
 * side chat, project environment, transcript quotes) take their titles from here, so each label has one
 * source and those modules stay out of the entry bundle.
 */
export const paneTitles = {
  en: {
    rewind: "Rewind", branchSummary: "Branch summary", browser: "Browser", browserVerification: "Browser verification",
    artifacts: "Artifacts", sideChat: "Side chat", sideChatOpen: "Open side chat", projectEnvironment: "Project and environment", memory: "Memory",
    quoteHint: "Say what to do with the quoted text…",
    environment: { local: "Local", wsl: "WSL 2", container: "Container", ssh: "SSH" } as Record<string, string>,
  },
  zh: {
    rewind: "回退", branchSummary: "分支摘要", browser: "浏览器", browserVerification: "浏览器验证",
    artifacts: "交付物", sideChat: "侧边问答", sideChatOpen: "打开侧边问答", projectEnvironment: "项目与环境", memory: "记忆",
    quoteHint: "说明要如何处理引用的内容…",
    environment: { local: "本机", wsl: "WSL 2", container: "容器", ssh: "SSH" } as Record<string, string>,
  },
};

export const paneTitlesFor = (locale: Locale) => paneTitles[locale];
