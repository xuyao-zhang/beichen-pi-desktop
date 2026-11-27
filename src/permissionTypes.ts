export type WorkbenchPermissionMode = "manual" | "accept-edits" | "plan" | "auto" | "bypass";

export interface WorkbenchPermissionStatus {
  mode: WorkbenchPermissionMode;
  managedWorktree: boolean;
  shell: { available: boolean; reason?: string };
}
