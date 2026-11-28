export interface DevPreviewScope {
  root: string;
  sessionId: string;
  taskId?: string;
}

/** Supplied by a trusted terminal or worker owner after checking its listener. */
export interface OwnedDevListener extends DevPreviewScope {
  origin: string;
  pid: number;
  startedAt: number;
}

export type DevPreviewCandidate =
  | { origin: string; url: string; source: "project"; framework: "vite" | "next"; script: string; state: "declared" }
  | { origin: string; url: string; source: "owned"; state: "responded"; statusCode: number }
  | { origin: string; url: string; source: "owned"; state: "unreachable" };

export interface WorkbenchDevDiscoveryApi {
  list(): Promise<DevPreviewCandidate[]>;
}
