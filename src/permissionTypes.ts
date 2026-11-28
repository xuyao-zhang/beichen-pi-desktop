export type WorkbenchPermissionMode = "manual" | "accept-edits" | "plan" | "auto" | "bypass";

export interface WorkbenchPermissionStatus {
  mode: WorkbenchPermissionMode;
  managedWorktree: boolean;
  shell: { available: boolean; reason?: string };
  /** Bypass is offered only after the Settings unlock (enforced again in the main process). */
  bypassUnlocked?: boolean;
  /** The folder's remembered mode, used when Plan ends with the session. */
  rememberedMode?: WorkbenchPermissionMode;
}

export type PermissionDecision = "allow" | "confirm" | "deny";
export type EffectiveRuleAction = "read" | "search" | "edit" | "protected-edit" | "read-only-command" | "command" | "web" | "mcp";
export type ProtectedReason = "secrets" | "instructions" | "configuration" | "dependencies" | "automation";

/** The read-only policy of the current session, one row per independent setting (electron/workbench/effective-rules.cjs). */
export interface WorkbenchEffectiveRules {
  at: number;
  cwd: string;
  sessionId: string | null;
  mode: { value: WorkbenchPermissionMode; source: "session" | "folder" | "default" | "product" | "invalid"; bypassUnlocked: boolean };
  actions: { action: EffectiveRuleAction; decision: PermissionDecision }[];
  rules: { deny: string[]; ask: string[]; allow: string[]; source: "settings" };
  protected: {
    source: "product";
    categories: { reason: ProtectedReason; names: string[]; directories?: string[]; except?: string[] }[];
    git: "denied";
    planBehavior: "denied" | "allowed" | "asks";
  };
  network: { policy: "blocked" | "internet-client"; granted: string; source: "session-grant" | "default"; reason?: string; unavailable?: boolean };
  trust: { state: "none" | "undecided" | "trusted" | "untrusted" | "unavailable"; source: "product" | "folder"; resources: { id: string; effect: "text" | "never" }[] };
  sandbox: {
    available: boolean; reason?: string; managedWorktree: boolean; isolation: "windows-appcontainer"; writable: string[];
    inherit: "core" | "none" | "all"; toolchains: { directory: string; tools: string[] }[]; source: "settings" | "product";
  };
}
