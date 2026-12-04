export type MemoryScope = "global" | "project";
export type MemoryScopeFilter = "all" | MemoryScope;
export type MemoryTier = "working" | "episodic" | "semantic";
export type MemoryKind = "fact" | "preference" | "decision" | "architecture" | "pitfall" | "entity";

export interface MemoryGraphNode extends MemoryNode {
  tier?: MemoryTier;
  projectKey?: string;
  sourceSessionId?: string;
  lastRecalledAt?: number;
  recallCount?: number;
  matchedVia?: string;
}

export interface MemoryGraphEdge extends MemoryEdge {
  sourceId?: string;
  targetId?: string;
  weight?: number;
}

export interface MemoryInjectionItem {
  id: string;
  title: string;
  scope: MemoryScope;
  tier?: MemoryTier;
  kind: string;
  pinned: boolean;
  confidence: number;
  score?: number;
  reasons?: string[];
  via?: string;
  tokens?: number;
}

export interface MemoryInjectionPreview {
  text: string;
  tokens: number;
  nodeIds: string[];
  budget?: number;
  items?: MemoryInjectionItem[];
  edges?: MemoryGraphEdge[];
}

export interface MemoryDraft {
  id?: string;
  title: string;
  content: string;
  scope: MemoryScope;
  tier: MemoryTier;
  kind: MemoryKind;
  tagsText: string;
  confidence: number;
  pinned: boolean;
}

export const MEMORY_TIERS: readonly MemoryTier[] = ["semantic", "episodic", "working"];
export const MEMORY_KINDS: readonly MemoryKind[] = ["fact", "preference", "decision", "architecture", "pitfall", "entity"];
export const MEMORY_RELATIONS: readonly string[] = ["depends_on", "relates_to", "supersedes", "part_of", "contradicts"];
