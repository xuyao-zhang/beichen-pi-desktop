import type { Locale } from "./types";
import { paneTitles } from "./shell/paneTitles.ts";

/**
 * The few project-and-environment strings the first paint needs (the title-bar environment label, the title of the
 * project panel and the reference-excerpt chips). The full dictionary is src/projectEnvironmentCopy.ts, which loads
 * with the panels that use it; it spreads these in, so each string has one home.
 */
export const projectEnvironmentLabels = {
  zh: {
    local: paneTitles.zh.environment.local,
    wsl: paneTitles.zh.environment.wsl,
    container: paneTitles.zh.environment.container,
    ssh: paneTitles.zh.environment.ssh,
    panelTitle: paneTitles.zh.projectEnvironment,
    attachedRefs: "引用片段",
    removeRef: "移除引用",
    sendRefs: "随消息发送并在发送前重新核验",
  },
  en: {
    local: paneTitles.en.environment.local,
    wsl: paneTitles.en.environment.wsl,
    container: paneTitles.en.environment.container,
    ssh: paneTitles.en.environment.ssh,
    panelTitle: paneTitles.en.projectEnvironment,
    attachedRefs: "Reference excerpts",
    removeRef: "Remove reference",
    sendRefs: "Sent with the message and re-verified before sending",
  },
} as const;

export type EnvironmentKind = "local" | "wsl" | "container" | "ssh";

export const projectEnvironmentLabelsFor = (locale: Locale) => projectEnvironmentLabels[locale];
export const environmentKindLabel = (locale: Locale, kind: string) =>
  (projectEnvironmentLabels[locale] as unknown as Record<string, string>)[kind] ?? kind;
