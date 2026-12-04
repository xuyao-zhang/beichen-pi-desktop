import type { Locale } from "../types.ts";
import type { WorkbenchPermissionMode } from "../permissionTypes.ts";

export interface PlanSlashCommandContext {
  locale: Locale;
  cwd?: string;
  currentMode?: WorkbenchPermissionMode;
  setPermissionMode?: (mode: WorkbenchPermissionMode) => Promise<void>;
  setToast: (message: string | null) => void;
  setInput: (value: string) => void;
}

export interface PlanSlashCommandResult {
  handled: boolean;
  forwardMessage?: string;
}

export async function handlePlanSlashCommand(
  _message: string,
  _ctx: PlanSlashCommandContext,
): Promise<PlanSlashCommandResult> {
  return { handled: false };
}
