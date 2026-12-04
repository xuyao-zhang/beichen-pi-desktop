import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { MessageLike } from "./context-budget.ts";

interface DirectiveEntry {
  action: "pin" | "mask" | "evict";
  updatedAt: number;
  reason?: string;
}

interface DirectiveLedger {
  v: number;
  sessionId: string;
  updatedAt: number;
  directives: Record<string, DirectiveEntry>;
}

interface DirectivesHost {
  normalizeSessionId(sessionId: unknown): string;
  directiveFilePath(xrayDir: string, sessionId: string): string;
  readDirectiveLedger(xrayDir: string, sessionId: string): DirectiveLedger;
  transformMessagesWithDirectives(
    messages: MessageLike[],
    branchEntries: unknown[],
    ledger: DirectiveLedger,
  ): MessageLike[];
}

interface CachedLedger {
  filePath: string;
  mtimeMs: number;
  size: number;
  ledger: DirectiveLedger;
}

const require = createRequire(import.meta.url);
let cachedHost: DirectivesHost | null | undefined;
let cachedLedger: CachedLedger | null = null;

function loadDirectivesHost(): DirectivesHost | null {
  if (cachedHost !== undefined) return cachedHost;
  const candidates: string[] = [];
  const envHost = process.env.BEICHEN_XRAY_DIRECTIVES_HOST;
  if (typeof envHost === "string" && envHost.trim()) candidates.push(envHost.trim());
  const localFallback = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "..",
    "..",
    "electron",
    "context-xray",
    "directives.cjs",
  );
  candidates.push(localFallback);

  for (const candidate of candidates) {
    try {
      const mod = require(candidate) as Partial<DirectivesHost>;
      if (
        mod
        && typeof mod.normalizeSessionId === "function"
        && typeof mod.directiveFilePath === "function"
        && typeof mod.readDirectiveLedger === "function"
        && typeof mod.transformMessagesWithDirectives === "function"
      ) {
        cachedHost = mod as DirectivesHost;
        return cachedHost;
      }
    } catch {
      // Try next candidate.
    }
  }
  cachedHost = null;
  return null;
}

function resolveSessionMeta(sessionCtx: ExtensionContext | undefined): {
  sessionId: string;
  xrayDir: string;
  branchEntries: unknown[];
} {
  const manager = sessionCtx?.sessionManager as unknown as {
    getSessionId?: () => string | undefined;
    getHeader?: () => { id?: string } | null | undefined;
    getSessionFile?: () => string | undefined;
    getBranch?: () => unknown[];
  } | undefined;

  const rawId = manager?.getSessionId?.() || manager?.getHeader?.()?.id || "";
  const sessionFile = manager?.getSessionFile?.() || "";
  const envDir = process.env.BEICHEN_XRAY_DIR?.trim() || "";
  const xrayDir = envDir || (sessionFile ? path.dirname(sessionFile) : "");
  const branchEntries = typeof manager?.getBranch === "function" ? manager.getBranch() : [];
  return {
    sessionId: typeof rawId === "string" ? rawId : "",
    xrayDir,
    branchEntries: Array.isArray(branchEntries) ? branchEntries : [],
  };
}

function loadCachedLedger(host: DirectivesHost, xrayDir: string, sessionId: string): DirectiveLedger | null {
  const safeId = host.normalizeSessionId(sessionId);
  if (!safeId || !xrayDir || !path.isAbsolute(xrayDir)) return null;
  let filePath: string;
  try {
    filePath = host.directiveFilePath(xrayDir, safeId);
  } catch {
    return null;
  }
  const stat = fs.statSync(filePath, { throwIfNoEntry: false });
  if (!stat || !stat.isFile()) {
    if (cachedLedger?.filePath === filePath) cachedLedger = null;
    return null;
  }
  if (cachedLedger && cachedLedger.filePath === filePath && cachedLedger.mtimeMs === stat.mtimeMs && cachedLedger.size === stat.size) {
    return cachedLedger.ledger;
  }
  const ledger = host.readDirectiveLedger(xrayDir, safeId);
  cachedLedger = { filePath, mtimeMs: stat.mtimeMs, size: stat.size, ledger };
  return ledger;
}

/**
 * Non-destructively applies per-session pin / Stage-1 reversible mask / evict
 * directives from <xrayDir>/<sessionId>.xray.json onto outgoing request messages.
 *
 * Guarantees:
 * - Never mutates JSONL session history (100% lossless restore via restoreAll).
 * - Never touches Zone 0 (systemPrompt & sorted tool schemas).
 * - Preserves referential identity when no directives apply (zero overhead).
 */
export function applyContextDirectives(messages: MessageLike[], sessionCtx: ExtensionContext): MessageLike[] {
  if (!Array.isArray(messages) || messages.length === 0) return messages;
  const host = loadDirectivesHost();
  if (!host) return messages;

  const { sessionId, xrayDir, branchEntries } = resolveSessionMeta(sessionCtx);
  if (!sessionId || !xrayDir) return messages;

  const ledger = loadCachedLedger(host, xrayDir, sessionId);
  if (!ledger || !ledger.directives || Object.keys(ledger.directives).length === 0) {
    return messages;
  }

  return host.transformMessagesWithDirectives(messages, branchEntries, ledger);
}

export function resetContextDirectivesCache(): void {
  cachedLedger = null;
}
