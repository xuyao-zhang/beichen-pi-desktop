export const BYPASS_CONSENT = "bypass-permissions-risk-understood";

export type SafetyStatus = {
  bypassUnlocked: boolean;
  /** A window currently runs in Bypass; locking waits until it leaves. */
  bypassInUse: boolean;
  settings:
    | { state: "ok" }
    | { state: "recovered"; recovered: "backup" | "defaults" | "none"; reason?: string; at: number; preserved?: string };
  /** Folders with a saved workspace-trust decision, newest first. */
  trust?: { decision: "trusted" | "untrusted"; path: string; at: number }[];
  /** The person's allow/ask/deny permission rules, applied in every folder and mode. */
  permissionRules?: PermissionRules;
};

export type PermissionRuleEffect = "deny" | "ask" | "allow";
export type PermissionRules = Record<PermissionRuleEffect, string[]>;

export type SandboxInherit = "core" | "none" | "all";

/** Settings → Safety → Sandbox tools: what a sandboxed command sees of this computer. */
export type SandboxToolsStatus = {
  inherit: SandboxInherit;
  /** Names of the host variables the sandbox currently inherits. */
  variables: string[];
  /** Host variables left out, with why (credential-looking names are always left out). */
  stripped: { name: string; reason: "secret" | "reserved" | "internal" | "invalid" | "limit" }[];
  toolchains: {
    directory: string;
    tools: string[];
    /** Still on the host Path. */
    found: boolean;
    /** allowed: on the sandbox Path and readable · available: readable, not yet allowed · needs-access: allowing grants read access · unreadable: allowed but the sandbox cannot read it. */
    state: "allowed" | "available" | "needs-access" | "unreadable";
    /** AppContainers can read the folder without a grant. */
    defaultAccess: boolean;
    access?: "default" | "granted";
  }[];
  capabilitySid?: string;
  unreadable?: boolean;
  /** The result of the action that returned this status. */
  outcome?: { ok: true; removal?: { command: string } } | { ok: false; code: "safety_toolchain_needs_administrator"; command: string };
};

export type SafetyApi = {
  status(): Promise<SafetyStatus>;
  setBypass(input: { unlocked: true; consent: typeof BYPASS_CONSENT } | { unlocked: false }): Promise<SafetyStatus>;
  revokeTrust?(input: { path: string }): Promise<SafetyStatus>;
  sandboxTools?(): Promise<SandboxToolsStatus>;
  allowToolchain?(input: { directory: string }): Promise<SandboxToolsStatus>;
  recheckToolchain?(input: { directory: string }): Promise<SandboxToolsStatus>;
  revokeToolchain?(input: { directory: string }): Promise<SandboxToolsStatus>;
  setSandboxEnvironment?(input: { inherit: SandboxInherit }): Promise<SandboxToolsStatus>;
  setPermissionRules?(input: PermissionRules): Promise<SafetyStatus>;
  onChanged(listener: () => void): () => void;
};
