export type EcosystemVendor = "claude" | "codex" | "gemini" | "plugin";
export type McpTransport = "stdio" | "http" | "sse";

interface CandidateBase {
  id: string;
  vendor: EcosystemVendor;
  title: string;
  source: string;
  projectRoot?: string;
}

export interface McpCandidate extends CandidateBase {
  kind: "mcp";
  transport: McpTransport;
  sourceEnabled: boolean;
  hasAuthentication: boolean;
  executable?: string;
  endpointOrigin?: string;
  declaredScopes: string[];
  environmentVariables: string[];
}

export type EcosystemCandidate =
  | McpCandidate
  | (CandidateBase & { kind: "skill"; fileCount: number; bytes: number })
  | (CandidateBase & { kind: "guidance"; bytes: number })
  | (CandidateBase & { kind: "project"; projectRoot: string });

export type EcosystemItem =
  | (McpCandidate & { revision: number; importedAt: string; enabled: boolean; environmentGrants: string[] })
  | (Exclude<EcosystemCandidate, McpCandidate> & { revision: number; importedAt: string });

export interface EcosystemPreview {
  revision: string;
  candidates: EcosystemCandidate[];
  issues: { vendor: EcosystemVendor; source: string; code: string }[];
}

export interface EcosystemImportSelection { revision: string; ids: string[] }
export interface EcosystemImportResult { imported: EcosystemItem[] }

export interface McpRuntimeScope { projectRoot?: string }

export interface McpServerStatus {
  item: Extract<EcosystemItem, { kind: "mcp" }>;
  connection: "disconnected" | "connecting" | "connected" | "failed";
  protocolVersion?: string;
  issue?: string;
  approvedTools: string[];
  tools?: { name: string; enabled: boolean; definitionHash: string }[];
  timings?: { connectionMs: number; discoveryMs: number; definitionBytes: number };
}

export interface McpServerAuthorization {
  id: string;
  revision: number;
  enabled: boolean;
  environmentGrants?: string[];
}

export type McpToolAuthorization = { id: string; revision: number; name: string } &
  ({ enabled: true; definitionHash: string } | { enabled: false });

export interface McpToolCall { serverId: string; name: string; args?: Record<string, unknown> }
