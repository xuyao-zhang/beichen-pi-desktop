export type HistorySearchScope = "active" | "archived" | "all";

export interface HistorySearchOptions {
  query: string;
  scope?: HistorySearchScope;
  limit?: number;
}

export interface HistorySearchHit {
  entryId: string;
  role: string;
  timestamp?: string;
  messageTimestamp?: number;
  before: string;
  match: string;
  after: string;
  /** True when the entry is on the session's current (leaf) branch, so it can be revealed in the transcript. */
  active: boolean;
}

export interface HistorySearchSession {
  sessionId: string;
  title: string;
  cwd: string;
  updatedAt: number;
  archived: boolean;
  pinned: boolean;
  parentSessionId?: string;
  matchCount: number;
  hits: HistorySearchHit[];
}

export interface HistorySearchResult {
  query: string;
  scope: HistorySearchScope;
  sessions: HistorySearchSession[];
  truncated: boolean;
}

export interface SteeringQueue {
  steering: string[];
  followUp: string[];
}
