import { createRequire } from "node:module";
import path from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { clearZone2Session, isZone2TailActive, setZone2Segment } from "./kv-prefix-probe.ts";

const MEMORY_TOOL_NAMES = ["memory_recall", "memory_save", "memory_forget"] as const;
const STATUS_COMMAND = "beichen-memory-status";
const DEFAULT_MAX_TOKENS = 900;

interface MemoryNodeRecord {
  id: string;
  scope: "global" | "project";
  cwd?: string;
  projectKey?: string;
  tier: "working" | "episodic" | "semantic";
  kind: "fact" | "preference" | "decision" | "architecture" | "pitfall" | "entity";
  title: string;
  content: string;
  tags: string[];
  confidence: number;
  pinned: boolean;
  sourceSessionId?: string;
  createdAt: number;
  updatedAt: number;
  lastRecalledAt?: number;
  recallCount?: number;
  matchedVia?: string;
}

interface MemoryEdgeRecord {
  id: string;
  fromId: string;
  toId: string;
  sourceId: string;
  targetId: string;
  relation: string;
  weight: number;
  createdAt: number;
}

interface MemoryInjectionResult {
  text: string;
  tokens: number;
  nodeIds: string[];
  budget: number;
}

interface MemoryStoreLike {
  search(input: Record<string, unknown>): MemoryNodeRecord[];
  save(input: Record<string, unknown>): MemoryNodeRecord;
  forget(input: Record<string, unknown>): { ok: boolean; removedIds: string[] };
  listEdgesForIds(ids: string[]): MemoryEdgeRecord[];
  stats(options?: { cwd?: string }): { total: number; globalCount: number; projectCount: number; edgeCount: number; pinnedCount: number };
  close(): void;
}

interface StoreHostModule {
  MemoryStore: new (filePath: string) => MemoryStoreLike;
}

interface InjectorHostModule {
  buildMemoryInjection(input: Record<string, unknown>): MemoryInjectionResult;
  appendMemoryBlock(systemPrompt: string, memoryBlock: string): string;
}

function resolveHostModulePath(envName: string, expectedBasename: string, fallbackRelative: string): string {
  const candidate = process.env[envName];
  if (candidate && path.isAbsolute(candidate) && path.basename(candidate) === expectedBasename) {
    return candidate;
  }
  return fallbackRelative;
}

function formatRecalledMemories(nodes: MemoryNodeRecord[], edges: MemoryEdgeRecord[]): string {
  if (!nodes.length) return "No matching durable memories found.";
  const lines = [`Recalled ${nodes.length} memory node(s):`];
  for (const node of nodes) {
    const flags = [
      node.id,
      node.scope,
      node.tier,
      node.kind,
      ...(node.pinned ? ["pinned"] : []),
      `conf:${node.confidence.toFixed(2)}`,
      ...(node.matchedVia ? [node.matchedVia] : []),
    ];
    const tags = node.tags.length ? ` [tags: ${node.tags.join(", ")}]` : "";
    lines.push(`- (${flags.join(" | ")}) ${node.title}: ${node.content}${tags}`);
  }
  if (edges.length) {
    lines.push("Graph links:");
    for (const edge of edges.slice(0, 16)) {
      lines.push(`  - ${edge.sourceId} --[${edge.relation}]--> ${edge.targetId}`);
    }
  }
  return lines.join("\n");
}

function resolveBudget(): number {
  const raw = Number(process.env.BEICHEN_MEMORY_MAX_TOKENS);
  if (Number.isFinite(raw) && raw >= 120 && raw <= 4_000) return Math.floor(raw);
  return DEFAULT_MAX_TOKENS;
}

export default function memoryTools(pi: ExtensionAPI) {
  const databasePath = process.env.BEICHEN_MEMORY_DATABASE;
  if (!databasePath || !path.isAbsolute(databasePath)) return;

  const require = createRequire(import.meta.url);
  const storeModulePath = resolveHostModulePath("BEICHEN_MEMORY_STORE_HOST", "store.cjs", "../../electron/memory/store.cjs");
  const injectorModulePath = resolveHostModulePath("BEICHEN_MEMORY_INJECTOR_HOST", "injector.cjs", "../../electron/memory/injector.cjs");

  let store: MemoryStoreLike | undefined;
  let injectorHost: InjectorHostModule | undefined;

  const getStore = (): MemoryStoreLike => {
    if (!store) {
      const mod = require(storeModulePath) as StoreHostModule;
      store = new mod.MemoryStore(databasePath);
    }
    return store;
  };

  const getInjector = (): InjectorHostModule => {
    if (!injectorHost) {
      injectorHost = require(injectorModulePath) as InjectorHostModule;
    }
    return injectorHost;
  };

  const assertToolScope = (ctx: ExtensionContext, toolName: string) => {
    if (ctx.mode !== "rpc" || !pi.getActiveTools().includes(toolName)) {
      throw new Error("Memory tools are unavailable in this session route.");
    }
  };

  pi.registerCommand(STATUS_COMMAND, {
    description: "Inspect cross-session memory graph status",
    handler: async (_args, ctx) => {
      try {
        const stats = getStore().stats({ cwd: ctx.cwd });
        ctx.ui.notify(
          `Memory graph active: ${stats.total} total (${stats.projectCount} project, ${stats.globalCount} global, ${stats.edgeCount} links).`,
          "info",
        );
      } catch {
        ctx.ui.notify("Memory graph store is unavailable.", "warning");
      }
    },
  });

  pi.registerTool({
    name: "memory_recall",
    label: "Recall durable memories",
    description:
      "Search the cross-session memory graph using full-text search (Chinese & English) plus 1-hop relation expansion across project and global scopes.",
    promptSnippet: "Recall durable project or global memories by keyword and graph links",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["query"],
      properties: {
        query: { type: "string", minLength: 1, maxLength: 512 },
        scope: { type: "string", enum: ["all", "project", "global"] },
        kind: { type: "string", enum: ["fact", "preference", "decision", "architecture", "pitfall", "entity"] },
        tier: { type: "string", enum: ["working", "episodic", "semantic"] },
        limit: { type: "integer", minimum: 1, maximum: 30 },
        includeRelated: { type: "boolean" },
      },
    },
    async execute(_id, rawArgs, signal, _update, ctx) {
      assertToolScope(ctx, "memory_recall");
      signal?.throwIfAborted();
      const args = rawArgs as {
        query: string;
        scope?: "all" | "project" | "global";
        kind?: string;
        tier?: string;
        limit?: number;
        includeRelated?: boolean;
      };
      const activeStore = getStore();
      const nodes = activeStore.search({
        query: args.query,
        cwd: ctx.cwd,
        scope: args.scope ?? "all",
        kind: args.kind,
        tier: args.tier,
        limit: args.limit ?? 10,
        includeRelated: args.includeRelated !== false,
        trackRecall: true,
      });
      const edges = activeStore.listEdgesForIds(nodes.map((node) => node.id));
      const text = formatRecalledMemories(nodes, edges);
      return {
        content: [{ type: "text", text }],
        details: { nodes, edges },
      };
    },
  });

  pi.registerTool({
    name: "memory_save",
    label: "Save durable memory",
    description:
      "Save or upsert a durable cross-session memory (decision, preference, architecture convention, pitfall, entity, or fact) with optional tags and graph relations to existing memory IDs.",
    promptSnippet: "Persist a durable fact, decision, preference, convention, or pitfall",
    executionMode: "sequential",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["title", "content"],
      properties: {
        title: { type: "string", minLength: 1, maxLength: 240 },
        content: { type: "string", minLength: 1, maxLength: 8_000 },
        scope: { type: "string", enum: ["project", "global"] },
        tier: { type: "string", enum: ["working", "episodic", "semantic"] },
        kind: { type: "string", enum: ["fact", "preference", "decision", "architecture", "pitfall", "entity"] },
        tags: { type: "array", items: { type: "string", maxLength: 48 }, maxItems: 24 },
        pinned: { type: "boolean" },
        confidence: { type: "number", minimum: 0.05, maximum: 1 },
        relations: {
          type: "array",
          maxItems: 16,
          items: {
            type: "object",
            additionalProperties: false,
            required: ["targetId", "relation"],
            properties: {
              targetId: { type: "string", minLength: 1, maxLength: 128 },
              relation: { type: "string", minLength: 1, maxLength: 64 },
              weight: { type: "number", minimum: 0.05, maximum: 1 },
            },
          },
        },
      },
    },
    async execute(_id, rawArgs, signal, _update, ctx) {
      assertToolScope(ctx, "memory_save");
      signal?.throwIfAborted();
      const args = rawArgs as {
        title: string;
        content: string;
        scope?: "project" | "global";
        tier?: "working" | "episodic" | "semantic";
        kind?: "fact" | "preference" | "decision" | "architecture" | "pitfall" | "entity";
        tags?: string[];
        pinned?: boolean;
        confidence?: number;
        relations?: Array<{ targetId: string; relation: string; weight?: number }>;
      };
      const activeStore = getStore();
      const saved = activeStore.save({
        ...args,
        cwd: ctx.cwd,
        sourceSessionId: ctx.sessionManager.getSessionId(),
      });
      const edges = activeStore.listEdgesForIds([
        saved.id,
        ...(args.relations ?? []).map((rel) => rel.targetId),
      ]).filter((edge) => edge.sourceId === saved.id || edge.targetId === saved.id);
      const summary = `Saved memory ${saved.id} (${saved.scope} / ${saved.tier} / ${saved.kind}${saved.pinned ? " / pinned" : ""}): ${saved.title}${edges.length ? ` · ${edges.length} link(s)` : ""}`;
      return {
        content: [{ type: "text", text: summary }],
        details: { node: saved, edges },
      };
    },
  });

  pi.registerTool({
    name: "memory_forget",
    label: "Forget durable memory",
    description:
      "Remove an obsolete or incorrect durable memory by exact memory id or best-matching query within the current scope.",
    promptSnippet: "Delete an obsolete or incorrect memory by id or query",
    executionMode: "sequential",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        id: { type: "string", minLength: 1, maxLength: 128 },
        query: { type: "string", minLength: 1, maxLength: 256 },
        scope: { type: "string", enum: ["all", "project", "global"] },
      },
    },
    async execute(_id, rawArgs, signal, _update, ctx) {
      assertToolScope(ctx, "memory_forget");
      signal?.throwIfAborted();
      const args = rawArgs as { id?: string; query?: string; scope?: "all" | "project" | "global" };
      if (!args.id && !args.query) {
        throw new Error("Provide either 'id' or 'query' to forget a memory.");
      }
      const result = getStore().forget({
        id: args.id,
        query: args.query,
        cwd: ctx.cwd,
        scope: args.scope ?? "all",
      });
      const text = result.ok
        ? `Removed ${result.removedIds.length} memory node(s): ${result.removedIds.join(", ")}.`
        : "No matching memory found to remove.";
      return {
        content: [{ type: "text", text }],
        details: result,
      };
    },
  });

  pi.on("before_agent_start", async (event, ctx) => {
    if (ctx.mode !== "rpc") return;
    try {
      const { buildMemoryInjection, appendMemoryBlock } = getInjector();
      const zone2Active = isZone2TailActive();
      const injection = buildMemoryInjection({
        store: getStore(),
        cwd: ctx.cwd,
        query: typeof event.prompt === "string" ? event.prompt : "",
        maxTokens: resolveBudget(),
        scope: "all",
        includeRelated: true,
        trackRecall: true,
        deterministic: zone2Active,
      });
      if (zone2Active) {
        // VETO-2: Per-turn FTS5 memory MUST NEVER mutate systemPrompt or persist into JSONL;
        // store strictly in-memory so kv-prefix-probe appends it at the outgoing Zone 2 tail only.
        setZone2Segment(ctx.sessionManager.getSessionId(), "memory", injection.text || null);
        return;
      }
      if (!injection.text) return;
      return {
        systemPrompt: appendMemoryBlock(event.systemPrompt, injection.text),
      };
    } catch {
      // Memory injection failure must never block an agent turn.
      return;
    }
  });

  pi.on("session_start", (_event, ctx) => {
    if (ctx.mode !== "rpc") {
      const hidden = new Set<string>(MEMORY_TOOL_NAMES);
      pi.setActiveTools(pi.getActiveTools().filter((name) => !hidden.has(name)));
    }
  });

  pi.on("session_shutdown", (_event, ctx) => {
    clearZone2Session(ctx?.sessionManager?.getSessionId?.());
    const active = store;
    store = undefined;
    try {
      active?.close();
    } catch {
      // Ignore shutdown close errors.
    }
  });
}
