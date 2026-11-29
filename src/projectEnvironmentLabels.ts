import type { Locale } from "./types";

/**
 * The few project-and-environment strings the first paint needs (the title-bar environment label, the title of the
 * project panel and the reference-excerpt chips). The full dictionary is src/projectEnvironmentCopy.ts, which loads
 * with the panels that use it; it spreads these in, so each string has one home.
 */
export const projectEnvironmentLabels = {
  zh: {
    local: "本机",
    wsl: "WSL 2",
    container: "容器",
    ssh: "SSH",
    panelTitle: "项目与环境",
    attachedRefs: "引用片段",
    removeRef: "移除引用",
    sendRefs: "随消息发送并在发送前重新核验",
  },
  en: {
    local: "Local",
    wsl: "WSL 2",
    container: "Container",
    ssh: "SSH",
    panelTitle: "Project and environment",
    attachedRefs: "Reference excerpts",
    removeRef: "Remove reference",
    sendRefs: "Sent with the message and re-verified before sending",
  },
} as const;

export type EnvironmentKind = "local" | "wsl" | "container" | "ssh";

export const projectEnvironmentLabelsFor = (locale: Locale) => projectEnvironmentLabels[locale];
export const environmentKindLabel = (locale: Locale, kind: string) =>
  (projectEnvironmentLabels[locale] as unknown as Record<string, string>)[kind] ?? kind;
