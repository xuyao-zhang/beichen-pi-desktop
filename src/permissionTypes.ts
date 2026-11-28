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
