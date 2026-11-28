export type EnvironmentKind = "wsl" | "container" | "ssh";
export type EnvironmentState = { state: string; verified: boolean; reason?: string; backend?: string; networking?: string; version?: string };
export type EnvironmentObservation = { state: "verified" | "configured" | "failed"; at: number; backend?: string; networking?: string; reason?: string };
export type EnvironmentProfile = {
  id: string; kind: EnvironmentKind; label: string; revision: number; verifiedNow: boolean; verifiedUntil?: number;
  summary: { distribution?: string; imageId?: string; endpoint?: string; host?: string; user?: string; port?: number };
  observation?: EnvironmentObservation;
};
export type EnvironmentDraft =
  | { kind: "wsl"; label: string; configuration: { distribution: string } }
  | { kind: "container"; label: string; configuration: { imageId: string; uid: number; gid: number; endpoint: "default" | "desktop-linux" } }
  | { kind: "ssh"; label: string; configuration: { host: string; user: string; port: number; hostKey: string; identityFile: string } };
export type WorkbenchEnvironmentView = {
  capabilities: {
    host: { platform: string; arch: string; release: string };
    local: EnvironmentState;
    wsl: EnvironmentState & { distributions?: { name: string; version: number; default: boolean }[] };
    container: EnvironmentState & { clients?: { engine: string; version?: string }[] };
    ssh: EnvironmentState;
  };
  profiles: EnvironmentProfile[];
  selection: { id: string; verified: boolean };
  remoteScopeSupported: boolean;
  /** False when this build routes shell operations to Local only. */
  nonLocalExecution?: boolean;
};
export type WorkbenchEnvironmentApi = {
  view(): Promise<WorkbenchEnvironmentView>;
  save(input: EnvironmentDraft): Promise<EnvironmentProfile>;
  verifyConfig(input: { id: string; revision: number }): Promise<EnvironmentProfile>;
  verify(input: { id: string; revision: number; consent: "run-native-probe" | "connect-trusted-host" }): Promise<EnvironmentProfile>;
  activate(input: { id: string; revision?: number }): Promise<{ id: string; verified: boolean }>;
};
