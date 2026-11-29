import type { Locale, ProfileId } from "../types.ts";

/** The plain names of the response profiles in both languages (electron/prompts.cjs carries the same names for the main process). */
export const PROFILE_NAMES: Readonly<Record<ProfileId, Readonly<Record<Locale, string>>>> = {
  codex: { zh: "均衡", en: "Balanced" },
  benchmark: { zh: "深入", en: "Thorough" },
  efficiency: { zh: "快速", en: "Fast" },
  ultra: { zh: "安静执行", en: "Quiet" },
  quantum: { zh: "安静 + 压缩思考", en: "Quiet + summarized reasoning" },
  ghost: { zh: "安静 + 舍弃旧思考", en: "Quiet + drop old reasoning" },
};

const REPORTED: Readonly<Record<string, ProfileId>> = {
  codex: "codex", balanced: "codex", benchmark: "benchmark", thorough: "benchmark", "extreme efficiency": "efficiency", efficiency: "efficiency", fast: "efficiency",
  "ultra max": "ultra", ultra: "ultra", quiet: "ultra", "quantum collapse": "quantum", quantum: "quantum", "ghost payload": "ghost", ghost: "ghost",
};

/** The plain name for a profile the agent reports by id or by an older shouted label ("CODEX", "ULTRA MAX"); anything else is shown as reported. */
export function profileDisplayName(reported: string, locale: Locale): string {
  const id = REPORTED[reported.trim().toLowerCase()];
  return id ? PROFILE_NAMES[id][locale] : reported;
}
