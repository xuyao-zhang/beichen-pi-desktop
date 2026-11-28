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
};

export type SafetyApi = {
  status(): Promise<SafetyStatus>;
  setBypass(input: { unlocked: true; consent: typeof BYPASS_CONSENT } | { unlocked: false }): Promise<SafetyStatus>;
  revokeTrust?(input: { path: string }): Promise<SafetyStatus>;
  onChanged(listener: () => void): () => void;
};
