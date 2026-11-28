export interface BrowserVerifierScope {
  root: string;
  sessionId: string;
  taskId?: string;
}

export interface VerificationViewport {
  width: number;
  height: number;
  mobile?: boolean;
}

export type VerificationKey = "Enter" | "Escape" | "Tab" | "Space" | "Backspace" |
  "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight" | "Home" | "End";

export type VerificationCondition =
  | { kind: "path"; path: string }
  | { kind: "visible"; target: string }
  | { kind: "text"; target: string; includes: string }
  | { kind: "screenshot"; baselineId: string };

export type VerificationAction =
  | { type: "navigate"; path: string }
  | { type: "snapshot" }
  | { type: "click"; target: string }
  | { type: "fill"; target: string; text: string }
  | { type: "select"; target: string; label: string }
  | { type: "key"; key: VerificationKey; target?: string }
  | ({ type: "viewport" } & VerificationViewport)
  | { type: "wait"; condition: Exclude<VerificationCondition, { kind: "screenshot" }>; timeoutMs?: number }
  | { type: "assert"; condition: VerificationCondition }
  | { type: "screenshot" };

export interface VerificationControl {
  target: string;
  role: "button" | "link" | "input" | "select" | "heading" | "status" | "text";
  label: string;
  options?: string[];
}

export interface VerificationSnapshot {
  path: string;
  viewport: Required<VerificationViewport>;
  controls: VerificationControl[];
  truncated: boolean;
}

export interface VerificationCapture {
  id: string;
  width: number;
  height: number;
  pixelSha256: string;
}

export interface VerificationActionResult {
  index: number;
  type: VerificationAction["type"];
  passed: boolean;
  path: string;
  elapsedMs: number;
  failure?: string;
  snapshot?: VerificationSnapshot;
  screenshot?: VerificationCapture;
  viewport?: Required<VerificationViewport>;
  /** Page errors that appeared during this step (console errors, failed requests). */
  errors?: { console: number; network: number; items?: Array<{ kind: "console" | "network"; message: string; url: string; status?: number }> };
}

/** One deduplicated page error: a console error or a failed approved-origin request. */
export interface VerificationPageError {
  message: string;
  url: string;
  status?: number;
  count: number;
  at: number;
}

/** Page errors a run observed; any console error or failed request fails the run (favicon probe excluded). */
export interface VerificationDiagnostics {
  consoleErrors: number;
  networkFailures: number;
  console: VerificationPageError[];
  network: VerificationPageError[];
  /** Requests outside the approved origin that the browser blocked (not page errors). */
  blocked: number;
}

export interface VerificationRun {
  id: string;
  origin: string;
  startPath: string;
  viewport: Required<VerificationViewport>;
  expiresAt: number;
}

export interface VerificationReport {
  id: string;
  runId: string;
  origin: string;
  startPath: string;
  result: "passed" | "failed" | "cancelled" | "unverified";
  stepCount: number;
  completedSteps: number;
  durationMs: number;
  createdAt: number;
  diagnostics?: { consoleErrors: number; networkFailures: number };
}

export interface VerificationWorkerEnvironment {
  BEICHEN_BROWSER_VERIFIER_PIPE: string;
  BEICHEN_BROWSER_VERIFIER_PROOF: string;
  BEICHEN_BROWSER_VERIFIER_SESSION: string;
  BEICHEN_BROWSER_VERIFIER_CWD: string;
}

export interface BrowserVerificationModel {
  provider: string;
  modelId: string;
  thinkingLevel: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
}

export interface BrowserVerificationRoleRequest {
  scope: BrowserVerifierScope;
  url: string;
  viewport?: VerificationViewport;
  selection: BrowserVerificationModel;
  instructions: string;
}

export interface BrowserVerificationRoleStatus {
  id: string;
  phase: "preparing" | "prepared" | "starting" | "running" | "finished" | "failed" | "cancelled";
  origin: string;
  startPath: string;
  selection: BrowserVerificationModel;
  expiresAt: number;
  workerSessionId?: string;
  tools?: ["browser_verify"];
  systemPromptBytes?: number;
  seededMessages?: number;
  issue?: string;
  report?: VerificationReport;
}
