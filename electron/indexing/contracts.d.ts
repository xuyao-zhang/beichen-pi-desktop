export type IndexKind = "file" | "directory" | "symbol" | "branch" | "session";
export interface IndexQuery { query: string; kinds?: IndexKind[]; limit?: number }
export type IndexHit =
  | { kind: "file" | "directory"; label: string; path: string }
  | { kind: "symbol"; label: string; path: string; line: number; column: number; symbolKind: string }
  | { kind: "branch"; label: string; ref: string; commit: string }
  | { kind: "session"; label: string; sessionId: string; updatedAt?: number };
export type IndexReference =
  | { kind: "file" | "directory"; path: string }
  | { kind: "symbol"; label: string; path: string; line: number; column: number }
  | { kind: "branch"; ref: string; commit: string }
  | { kind: "session"; sessionId: string };
export interface IndexSearch { hits: IndexHit[]; generation: number; truncated: boolean }
export interface IndexLocationInput { path: string; line: number; column: number }
export type IndexLocation = IndexLocationInput & { length: number; kind: "definition" | "reference" };
export interface IndexLocations { locations: IndexLocation[]; generation: number; truncated: boolean }
export interface IndexTextInput { query: string; path?: string; limit?: number; ignoreCase?: boolean }
export interface IndexTextResult { matches: (IndexLocationInput & { length: number; preview: string })[]; truncated: boolean }
export interface IndexStats { found: number; reused: number; parsed: number; changed: number; removed: number; truncated: boolean }
export interface IndexStatus {
  root: string;
  repository?: string;
  generation: number;
  scanning: boolean;
  watching: boolean;
  ripgrep: boolean;
  semanticLanguages: ("typescript" | "javascript")[];
  stats: IndexStats;
  issue?: string;
}
