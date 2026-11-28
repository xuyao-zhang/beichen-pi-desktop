import type { ProjectTrustState } from "./runContextTypes";

// The composer's Trust chip needs only these words; the full trust card copy loads with the Project pane.
export const projectTrustChipCopy = {
  zh: {
    chip: "信任",
    states: { none: "无需信任", undecided: "待决定", trusted: "已信任", untrusted: "未信任" } as Record<ProjectTrustState, string>,
  },
  en: {
    chip: "Trust",
    states: { none: "Not needed", undecided: "Undecided", trusted: "Trusted", untrusted: "Not trusted" } as Record<ProjectTrustState, string>,
  },
} as const;
