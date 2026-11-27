export type EcosystemVendor = "claude" | "codex" | "gemini";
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
