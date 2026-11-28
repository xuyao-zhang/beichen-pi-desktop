import type { WorkbenchPermissionMode } from "./permissionTypes";

export type NetworkPolicy = "blocked" | "internet-client";

/** The effective run context, read back from the trusted host and the live Pi session. */
export type WorkbenchRunContext = {
  scope: { sessionId: string; cwd: string; taskId?: string };
  environment: { id: string; kind: "local" | "wsl" | "container" | "ssh"; backend: string; verified: boolean; reason?: string; detail?: string };
  project: { title: string; folders: number; references: number; referenceRoot?: string };
  worktree: { id: string; branch: string; root: string } | null;
  permission: { mode: WorkbenchPermissionMode; nativePolicy: boolean; shell: boolean; reason?: string };
  network: {
    policy: NetworkPolicy;
    granted: NetworkPolicy;
    supported: boolean;
    grantId?: string;
    capabilitySid?: string;
    reason?: string;
    detail?: string;
  };
  model: { provider: string; id: string; name?: string } | null;
  thinking?: string;
  trust?: ProjectTrustView;
  /** Plan mode runs the session as a read-only planner; other modes execute. `profile` is the active performance mode. */
  role?: { id: "planner" | "executor"; profile?: string };
};

export type ExecutionAuditEntry = {
  id: string;
  at: number;
  finishedAt?: number;
  durationMs?: number;
  sessionId: string;
  workspaceId: string;
  environment: string;
  backend: string;
  permissionMode: WorkbenchPermissionMode;
  command: { sha256: string; preview: string };
  network: { requested: NetworkPolicy; granted: NetworkPolicy; effective: NetworkPolicy; grantId?: string };
  outcome: "running" | "completed" | "failed" | "cancelled" | "refused" | "interrupted";
  exitCode?: number;
  token?: { appContainer: boolean; jobAssigned: boolean; network?: NetworkPolicy; capabilityCount?: number; networkCapabilitySid?: string | null };
  stdoutBytes?: number;
  stderrBytes?: number;
  truncated?: boolean;
  reason?: string;
};

/** Beichen workspace trust for the session folder; Pi itself always runs with project trust off. */
export type ProjectTrustState = "none" | "undecided" | "trusted" | "untrusted";
export type ProjectTrustView = {
  state: ProjectTrustState;
  /** "text": loaded when trusted (skills, prompt templates). "never": settings, extensions and other code are never loaded. */
  resources: { id: string; path: string; effect: "text" | "never" }[];
  decidedAt?: number;
};

export type NetworkPolicyEvent = { kind: "granted" | "revoked"; policy: NetworkPolicy; grantId: string; at: number; actor: string };

export type WorkbenchRunContextApi = {
  view(): Promise<WorkbenchRunContext>;
  setNetwork(input: { policy: "internet-client"; consent: "internet-client-for-this-session" } | { policy: "blocked"; consent: null }):
    Promise<{ policy: NetworkPolicy; changed: boolean; grantedAt?: number }>;
  audit(): Promise<{ runs: ExecutionAuditEntry[]; network: NetworkPolicyEvent[] }>;
  setTrust?(input: { decision: "trusted" | "untrusted" | "reset" }): Promise<ProjectTrustView>;
  onChanged(listener: () => void): () => void;
};
