/**
 * Coalesces `tool_execution_update` partial results before they reach React state. Pi re-sends the
 * accumulated output on every update, so only the newest partial per tool call matters; at most one
 * state update is made per interval, and a tool's final result always wins over a buffered partial.
 */
export interface ToolUpdateTimers {
  now(): number;
  timeout(callback: () => void, ms: number): number;
  cancel(handle: number): void;
}

export interface ToolUpdateBatcher {
  push(toolCallId: string, partial: unknown): void;
  /** Forget a buffered partial (call before applying the tool's final result). */
  drop(toolCallId: string): void;
  flush(): void;
  cancel(): void;
}

const browserTimers: ToolUpdateTimers = {
  now: () => performance.now(),
  timeout: (callback, ms) => window.setTimeout(callback, ms),
  cancel: (handle) => window.clearTimeout(handle),
};

export function createToolUpdateBatcher(apply: (updates: ReadonlyMap<string, unknown>) => void, intervalMs = 100,
  timers: ToolUpdateTimers = browserTimers): ToolUpdateBatcher {
  let pending = new Map<string, unknown>();
  let timer: number | null = null;
  let lastFlush = -Infinity;
  const flush = () => {
    if (timer !== null) timers.cancel(timer);
    timer = null;
    if (!pending.size) return;
    const batch = pending;
    pending = new Map();
    lastFlush = timers.now();
    apply(batch);
  };
  return {
    push(toolCallId, partial) {
      pending.set(toolCallId, partial);
      if (timer !== null) return;
      const wait = Math.max(0, lastFlush + intervalMs - timers.now());
      if (wait === 0) flush();
      else timer = timers.timeout(flush, wait);
    },
    drop(toolCallId) {
      pending.delete(toolCallId);
    },
    flush,
    cancel() {
      if (timer !== null) timers.cancel(timer);
      timer = null;
      pending = new Map();
    },
  };
}
