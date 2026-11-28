export interface PreviewViewport {
  width: number;
  height: number;
}

export interface PreviewBounds extends Partial<PreviewViewport> {
  x?: number;
  y?: number;
  visible: boolean;
}

export interface PreviewDiagnostic {
  id: number;
  kind: "console" | "network" | "blocked";
  severity: "debug" | "info" | "warning" | "error";
  url: string;
  message: string;
  status?: number;
  /** A page error that fails verification (console error or failed approved-origin request). */
  fails?: boolean;
  at: number;
}

export interface BrowserPreviewState {
  id: string;
  origin: string;
  url: string;
  viewport: PreviewViewport;
  loading: boolean;
  error: string;
  diagnostics: PreviewDiagnostic[];
  recordingAvailable: boolean;
  recording: { stepCount: number; truncated: boolean } | null;
  replay: { index: number; total: number; cancelling: boolean } | null;
}

export interface BrowserVerificationArtifact {
  id: string;
  kind: "recording" | "screenshot" | "verification";
  origin: string;
  runId: string;
  createdAt: number;
  filePath: string;
  stepCount?: number;
  truncated?: boolean;
  width?: number;
  height?: number;
  result?: "passed" | "failed" | "cancelled";
  failure?: string;
  completedSteps?: number;
}

export type BrowserRecordedStep =
  | { type: "click" | "input"; selector: string }
  | { type: "navigate"; path: string }
  | { type: "viewport"; width: number; height: number }
  | { type: "scroll"; x: number; y: number }
  | { type: "screenshot"; artifactId: string };

export interface BrowserArtifactDetails {
  artifact: BrowserVerificationArtifact;
  steps: BrowserRecordedStep[];
  results: Array<{ index: number; type: string; passed: boolean; failure?: string }>;
}
