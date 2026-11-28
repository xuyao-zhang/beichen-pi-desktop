import type { BrowserVerificationModel, BrowserVerificationRoleRequest, BrowserVerificationRoleStatus,
  VerificationAction, VerificationActionResult, VerificationCapture, VerificationDiagnostics, VerificationReport } from "../electron/browser-verifier/contracts";
import type { Locale } from "./types";

export interface BrowserVerificationModelChoice extends Pick<BrowserVerificationModel, "provider" | "modelId"> {
  label: string;
  thinkingLevels: BrowserVerificationModel["thinkingLevel"][];
}

export interface BrowserVerificationDesktopApi {
  inspect(): Promise<{ canRun: boolean; models: BrowserVerificationModelChoice[]; role: BrowserVerificationRoleStatus | null }>;
  prepare(input: Omit<BrowserVerificationRoleRequest, "scope"> & { locale: Locale }):
    Promise<BrowserVerificationRoleStatus | { cancelled: true }>;
  start(id: string): Promise<BrowserVerificationRoleStatus>;
  cancel(id: string): Promise<BrowserVerificationRoleStatus>;
  list(): Promise<VerificationReport[]>;
  read(id: string): Promise<{ report: VerificationReport; steps: Array<{ type: VerificationAction["type"] }>;
    results: VerificationActionResult[]; diagnostics?: VerificationDiagnostics }>;
  screenshot(id: string): Promise<{ screenshot: VerificationCapture; origin: string; dataUrl: string }>;
  onChanged(callback: () => void): () => void;
}
