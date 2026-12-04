import { useSyncExternalStore } from "react";

export interface TurnUsageBreakdown {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  totalTokens: number;
  costUsd?: number;
}

export interface TurnTelemetryEntry {
  turnId: string;
  sessionId?: string;
  startedAt: number;
  firstTokenAt?: number;
  settledAt?: number;
  ttftMs?: number;
  durationMs?: number;
  outputTokens: number;
  tokensPerSecond?: number;
  cacheHitRate?: number;
  usage?: TurnUsageBreakdown;
  error?: boolean;
}

export interface TurnTelemetrySnapshot {
  active: TurnTelemetryEntry | null;
  history: readonly TurnTelemetryEntry[];
  last: TurnTelemetryEntry | null;
}

const MAX_HISTORY = 40;
let turnCounter = 0;
let snapshot: TurnTelemetrySnapshot = { active: null, history: [], last: null };
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

export function recordTurnStart(input?: { sessionId?: string; at?: number }): void {
  const startedAt = input?.at ?? performance.now();
  const entry: TurnTelemetryEntry = {
    turnId: `turn-${++turnCounter}`,
    sessionId: input?.sessionId,
    startedAt,
    outputTokens: 0,
  };
  snapshot = { ...snapshot, active: entry };
  emit();
}

export function recordFirstToken(at: number = performance.now()): void {
  const active = snapshot.active;
  if (!active || active.firstTokenAt !== undefined) return;
  const ttftMs = Math.max(0, Math.round(at - active.startedAt));
  snapshot = { ...snapshot, active: { ...active, firstTokenAt: at, ttftMs } };
  emit();
}

export function recordTurnSettled(input?: {
  at?: number;
  outputTokens?: number;
  usage?: Partial<TurnUsageBreakdown>;
  error?: boolean;
}): void {
  const active = snapshot.active;
  if (!active) return;
  const settledAt = input?.at ?? performance.now();
  const durationMs = Math.max(1, Math.round(settledAt - active.startedAt));
  const outputTokens = Math.max(0, input?.outputTokens ?? input?.usage?.output ?? active.outputTokens);
  const decodeMs = active.firstTokenAt !== undefined ? Math.max(1, settledAt - active.firstTokenAt) : durationMs;
  const tokensPerSecond = outputTokens > 0 ? Number(((outputTokens * 1000) / decodeMs).toFixed(1)) : 0;
  const inputTokens = input?.usage?.input ?? 0;
  const cacheRead = input?.usage?.cacheRead ?? 0;
  const cacheDenom = inputTokens + cacheRead;
  const cacheHitRate = cacheDenom > 0 ? Number(((cacheRead / cacheDenom) * 100).toFixed(1)) : undefined;
  const usage: TurnUsageBreakdown | undefined = input?.usage
    ? {
        input: inputTokens,
        output: outputTokens,
        cacheRead,
        cacheWrite: input.usage.cacheWrite ?? 0,
        totalTokens: input.usage.totalTokens ?? inputTokens + outputTokens + cacheRead + (input.usage.cacheWrite ?? 0),
        costUsd: input.usage.costUsd,
      }
    : undefined;
  const settled: TurnTelemetryEntry = {
    ...active,
    settledAt,
    durationMs,
    outputTokens,
    tokensPerSecond,
    cacheHitRate,
    usage,
    error: input?.error,
  };
  const history = [...snapshot.history, settled].slice(-MAX_HISTORY);
  snapshot = { active: null, history, last: settled };
  emit();
}

export function resetTurnTelemetry(): void {
  snapshot = { active: null, history: [], last: null };
  emit();
}

export function getTurnTelemetrySnapshot(): TurnTelemetrySnapshot {
  return snapshot;
}

export function useTurnTelemetry(): TurnTelemetrySnapshot {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getTurnTelemetrySnapshot,
    getTurnTelemetrySnapshot,
  );
}
