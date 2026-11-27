export const ruleStandards = ["gemini", "claude", "agents", "guardrails"] as const;
export const hookEvents = ["UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop"] as const;

export type RuleStandard = (typeof ruleStandards)[number];
export type HookEvent = (typeof hookEvents)[number];
export type RuleSourceState = "active" | "empty" | "disabled" | "omitted" | "refused" | "out-of-scope" | "shadowed";

export type RuleSource = {
  id: string;
  storageId?: string;
  standard: RuleStandard;
  label?: string;
  file?: string;
  origin: "project" | "global";
  state: RuleSourceState;
  priority: number;
  sha256?: string;
  body?: string;
  reason?: string;
  scope: { directory: string; selected: boolean; targets: string[]; rulePaths?: string[] };
  includes?: { file: string; state: string; sha256?: string; bytes?: number }[];
};

export type RuleSnapshot = {
  root: string;
  cwd: string;
  targets: string[];
  savedTargets?: string[];
  priority: RuleStandard[];
  sources: RuleSource[];
  conflicts: { kind: "override" | "different-section"; sourceIds: string[]; higherPriority: string; heading?: string }[];
  issues: { file?: string; sourceId?: string; reason: string }[];
  context: string;
  digest: string;
  bytes: number;
  maxContextBytes: number;
  lastRun?: { digest: string; recordedAt: number; nativePreservedCount: number; nativeDeduplicationVerified: boolean };
  matchesLastRun?: boolean;
};

export type GlobalRuleDraft = { standard: RuleStandard; label: string; content: string; expectedSha?: string; enabled?: boolean };
export type HookDraft = {
  id?: string;
  expectedRevision?: string;
  label: string;
  event: HookEvent;
  tool?: string | null;
  script: string;
  content?: boolean;
  position?: number;
};
export type HookDefinition = HookDraft & { id: string; revision: string; approved: boolean; enabled: boolean };
export type HookAudit = {
  id: string;
  hookId: string;
  event: HookEvent;
  state: string;
  started: number;
  finished: number | null;
  code: string | null;
  exitCode: number | null;
};

export type HookView = { projectRoot: string; workspaceId?: string; available: boolean; reason?: string; hooks: HookDefinition[]; audit: HookAudit[] };

export type WorkbenchRulesApi = {
  inspect(): Promise<RuleSnapshot>;
  targets(input: { targetPaths: string[] }): Promise<RuleSnapshot>;
  importGlobal(input: GlobalRuleDraft): Promise<unknown>;
  setGlobalEnabled(input: { id: string; enabled: boolean }): Promise<unknown>;
  hooks(): Promise<HookView>;
  saveHook(input: HookDraft): Promise<HookDefinition>;
  setHookEnabled(input: { id: string; expectedRevision: string; enabled: boolean }): Promise<HookDefinition>;
};
