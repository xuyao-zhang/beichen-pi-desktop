import type {
  IndexHit, IndexLocationInput, IndexLocations, IndexQuery, IndexReference, IndexSearch, IndexStatus, IndexTextInput, IndexTextResult,
} from "../electron/indexing/contracts";
import type { Locale } from "./types";

export interface WorkspaceIndexApi {
  status(): Promise<IndexStatus>;
  refresh(): Promise<IndexStatus>;
  search(input: IndexQuery): Promise<IndexSearch>;
  resolveReferences(input: { targets: IndexReference[] }): Promise<IndexHit[]>;
  definitions(input: IndexLocationInput): Promise<IndexLocations>;
  references(input: IndexLocationInput): Promise<IndexLocations>;
  text(input: IndexTextInput): Promise<IndexTextResult>;
  onChange(callback: () => void): () => void;
}

export const workspaceIndexTitle = (locale: Locale) => locale === "zh" ? "索引" : "Index";

export function workspaceReferenceTarget(hit: IndexHit): IndexReference {
  switch (hit.kind) {
    case "session": return { kind: hit.kind, sessionId: hit.sessionId };
    case "branch": return { kind: hit.kind, ref: hit.ref, commit: hit.commit };
    case "symbol": return { kind: hit.kind, label: hit.label, path: hit.path, line: hit.line, column: hit.column };
    default: return { kind: hit.kind, path: hit.path };
  }
}

export function workspaceReferenceError(locale: Locale, error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  if (/\bindex_(scope_unavailable|reference_changed|reference_invalid)\b/.test(message)) {
    return locale === "zh" ? "项目引用已变更，请重新选择。" : "The workspace references changed. Select them again.";
  }
  return message;
}
