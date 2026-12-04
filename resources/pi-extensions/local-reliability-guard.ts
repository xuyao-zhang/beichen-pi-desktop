import { createHash } from "node:crypto";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { repairToolArguments, type JsonSchemaLike } from "./local-tool-arg-normalizer.ts";

export interface LoopBreakerConfig {
  enabled?: boolean;
  /** Identical failing tool-call threshold before hard circuit-break (default 3). */
  identicalErrorLimit?: number;
  /** Number of alternating A->B cycles before hard circuit-break (default 2, i.e. A->B->A->B). */
  pingPongCycles?: number;
  /** Consecutive failing tool calls before hard circuit-break (default 5). */
  consecutiveErrorLimit?: number;
  /** Enable 4-stage zero-LLM tool-arg repair (default true). */
  toolArgRepair?: boolean;
}

export type LoopTripKind = "identical-failure" | "ping-pong-cycle" | "consecutive-errors";

export interface LoopTripEvent {
  type: "loop-tripped";
  kind: LoopTripKind;
  toolName: string;
  count: number;
  summary: string;
  suggestion: string;
  timestamp: number;
}

export interface LoopDecision {
  action: "allow" | "nudge" | "trip";
  kind?: LoopTripKind;
  nudgeText?: string;
  reason?: string;
  event?: LoopTripEvent;
}

export interface LoopBreaker {
  reset(): void;
  beforeToolCall(toolName: string, input: unknown): LoopDecision;
  afterToolResult(toolName: string, input: unknown, isError: boolean, errorSummary?: string): LoopDecision;
  readonly tripped: LoopTripEvent | null;
  readonly consecutiveErrors: number;
}

function stableStringify(value: unknown): string {
  if (value === null || value === undefined) return String(value);
  if (typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(record[k])}`).join(",")}}`;
}

function callSignature(toolName: string, input: unknown): string {
  const hash = createHash("sha256").update(`${toolName}\0${stableStringify(input)}`).digest("hex").slice(0, 16);
  return `${toolName}#${hash}`;
}

/**
 * Pure per-turn Agent Loop-Breaker state machine:
 * - Identical failing tool args (3x): soft self-correction nudge at 2x, hard trip at 3x.
 * - Ping-pong A->B->A->B cycles (2x): soft nudge at A->B->A, hard trip at A->B->A->B.
 * - Consecutive tool errors (5x): soft nudge at 3x, hard trip at 5x.
 */
export function createLoopBreaker(config: LoopBreakerConfig = {}): LoopBreaker {
  const enabled = config.enabled !== false;
  const identicalLimit = Math.max(2, config.identicalErrorLimit ?? 3);
  const pingPongCycles = Math.max(2, config.pingPongCycles ?? 2);
  const consecutiveLimit = Math.max(3, config.consecutiveErrorLimit ?? 5);

  const failedCounts = new Map<string, number>();
  const recentHistory: Array<{ sig: string; toolName: string }> = [];
  let consecutiveErrors = 0;
  let nudgedIdentical = new Set<string>();
  let nudgedPingPong = false;
  let nudgedConsecutive = false;
  let tripped: LoopTripEvent | null = null;

  const makeTrip = (kind: LoopTripKind, toolName: string, count: number, summary: string): LoopDecision => {
    const suggestion = "Consider switching to a stronger model or escalating to cloud for this step.";
    const event: LoopTripEvent = {
      type: "loop-tripped",
      kind,
      toolName,
      count,
      summary,
      suggestion,
      timestamp: Date.now(),
    };
    tripped = event;
    return {
      action: "trip",
      kind,
      reason: `Reliability circuit-breaker tripped (${kind}): ${summary} ${suggestion}`,
      event,
    };
  };

  const detectPingPong = (history: Array<{ sig: string; toolName: string }>): { cycles: number; a: string; b: string } | null => {
    const needed = pingPongCycles * 2;
    if (history.length < 3) return null;
    const tail = history.slice(-Math.max(needed, 4));
    if (tail.length >= needed) {
      const a = tail[tail.length - needed].sig;
      const b = tail[tail.length - needed + 1].sig;
      if (a !== b) {
        let matches = true;
        for (let i = 0; i < needed; i++) {
          const expected = i % 2 === 0 ? a : b;
          if (tail[tail.length - needed + i].sig !== expected) {
            matches = false;
            break;
          }
        }
        if (matches) return { cycles: pingPongCycles, a, b };
      }
    }
    // Check 3-step warning prefix A -> B -> A
    if (tail.length >= 3) {
      const a = tail[tail.length - 3].sig;
      const b = tail[tail.length - 2].sig;
      const c = tail[tail.length - 1].sig;
      if (a !== b && a === c) return { cycles: 1.5, a, b };
    }
    return null;
  };

  return {
    reset() {
      failedCounts.clear();
      recentHistory.length = 0;
      consecutiveErrors = 0;
      nudgedIdentical = new Set<string>();
      nudgedPingPong = false;
      nudgedConsecutive = false;
      tripped = null;
    },

    beforeToolCall(toolName: string, input: unknown): LoopDecision {
      if (!enabled) return { action: "allow" };
      if (tripped) {
        return {
          action: "trip",
          kind: tripped.kind,
          reason: `Reliability circuit-breaker already tripped for this turn (${tripped.kind}). ${tripped.suggestion}`,
          event: tripped,
        };
      }

      const sig = callSignature(toolName, input);
      const priorFails = failedCounts.get(sig) ?? 0;
      if (priorFails >= identicalLimit) {
        return makeTrip(
          "identical-failure",
          toolName,
          priorFails + 1,
          `Tool "${toolName}" attempted again after ${priorFails} identical failing calls.`,
        );
      }

      // Preview ping-pong with this incoming call appended.
      const preview = [...recentHistory, { sig, toolName }];
      const pingPong = detectPingPong(preview);
      if (pingPong && pingPong.cycles >= pingPongCycles) {
        return makeTrip(
          "ping-pong-cycle",
          toolName,
          pingPongCycles,
          `Detected ${pingPongCycles}x repeating A->B->A->B tool loop involving "${toolName}".`,
        );
      }

      if (consecutiveErrors >= consecutiveLimit) {
        return makeTrip(
          "consecutive-errors",
          toolName,
          consecutiveErrors,
          `Reached ${consecutiveErrors} consecutive tool errors in one turn.`,
        );
      }

      recentHistory.push({ sig, toolName });
      if (recentHistory.length > 16) recentHistory.shift();
      return { action: "allow" };
    },

    afterToolResult(toolName: string, input: unknown, isError: boolean, errorSummary = ""): LoopDecision {
      if (!enabled) return { action: "allow" };
      const sig = callSignature(toolName, input);

      if (!isError) {
        consecutiveErrors = 0;
        // Still check if we're in an unproductive A->B->A cycle even on non-error reads/edits.
        const pingPong = detectPingPong(recentHistory);
        if (pingPong && pingPong.cycles === 1.5 && !nudgedPingPong) {
          nudgedPingPong = true;
          return {
            action: "nudge",
            kind: "ping-pong-cycle",
            nudgeText: `[Reliability Guard] Alternating tool cycle detected around "${toolName}". Change strategy instead of repeating the previous two calls.`,
          };
        }
        return { action: "allow" };
      }

      consecutiveErrors++;
      const nextFails = (failedCounts.get(sig) ?? 0) + 1;
      failedCounts.set(sig, nextFails);

      if (nextFails >= identicalLimit) {
        return makeTrip(
          "identical-failure",
          toolName,
          nextFails,
          `Tool "${toolName}" failed ${nextFails} times with identical arguments.${errorSummary ? ` Last error: ${errorSummary.slice(0, 160)}` : ""}`,
        );
      }

      if (consecutiveErrors >= consecutiveLimit) {
        return makeTrip(
          "consecutive-errors",
          toolName,
          consecutiveErrors,
          `Tool calls failed ${consecutiveErrors} times in a row.${errorSummary ? ` Last error: ${errorSummary.slice(0, 160)}` : ""}`,
        );
      }

      if (nextFails === identicalLimit - 1 && !nudgedIdentical.has(sig)) {
        nudgedIdentical.add(sig);
        return {
          action: "nudge",
          kind: "identical-failure",
          nudgeText: `[Reliability Guard] "${toolName}" failed ${nextFails} times with the same arguments. Do not repeat the exact same call; inspect the error and adjust parameters or inspect the file first.`,
        };
      }

      const nudgeAtConsecutive = Math.max(2, Math.floor(consecutiveLimit * 0.6));
      if (consecutiveErrors >= nudgeAtConsecutive && !nudgedConsecutive) {
        nudgedConsecutive = true;
        return {
          action: "nudge",
          kind: "consecutive-errors",
          nudgeText: `[Reliability Guard] ${consecutiveErrors} consecutive tool calls failed. Pause, re-verify assumptions, or ask the user / escalate to a stronger model before retrying.`,
        };
      }

      return { action: "allow" };
    },

    get tripped() {
      return tripped;
    },
    get consecutiveErrors() {
      return consecutiveErrors;
    },
  };
}

function readEnvConfig(): LoopBreakerConfig {
  const raw = process.env.BEICHEN_RELIABILITY_CONFIG;
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return {
      enabled: parsed.loopBreaker !== false,
      identicalErrorLimit: typeof parsed.identicalErrorLimit === "number" ? parsed.identicalErrorLimit : undefined,
      pingPongCycles: typeof parsed.pingPongCycles === "number" ? parsed.pingPongCycles : undefined,
      consecutiveErrorLimit: typeof parsed.consecutiveErrorLimit === "number" ? parsed.consecutiveErrorLimit : undefined,
      toolArgRepair: parsed.toolArgRepair !== false,
    };
  } catch {
    return {};
  }
}

function emitReliabilityEvent(payload: Record<string, unknown>) {
  try {
    process.stderr.write(`BEICHEN_RELIABILITY_EVENT ${JSON.stringify(payload)}\n`);
  } catch {
    // Telemetry stderr write never disrupts tool execution.
  }
}

export default function localReliabilityGuard(pi: ExtensionAPI) {
  const config = readEnvConfig();
  const breaker = createLoopBreaker(config);
  const repairEnabled = config.toolArgRepair !== false;
  const recentInputs = new Map<string, unknown>();

  pi.on("turn_start", () => {
    breaker.reset();
    recentInputs.clear();
  });

  pi.on("agent_start", () => {
    breaker.reset();
    recentInputs.clear();
  });

  pi.on("tool_call", (event) => {
    // 1. 4-stage zero-LLM tool-arg repair when args arrived malformed or aliased.
    if (repairEnabled && event.input && typeof event.input === "object") {
      const toolDef = pi.getAllTools().find((t) => t.name === event.toolName);
      const schema = (toolDef && "parameters" in toolDef ? (toolDef as { parameters?: JsonSchemaLike }).parameters : null) ?? null;
      const repaired = repairToolArguments(event.input, {
        toolName: event.toolName,
        schema,
        strictPaths: true,
      });
      if (repaired.ok && repaired.repaired && repaired.args) {
        const target = event.input as Record<string, unknown>;
        for (const key of Object.keys(target)) delete target[key];
        Object.assign(target, repaired.args);
        emitReliabilityEvent({
          type: "tool-repaired",
          toolName: event.toolName,
          stages: repaired.stages,
          aliases: repaired.aliasesApplied,
          coercions: repaired.coercionsApplied,
          timestamp: Date.now(),
        });
      }
    }

    if (event.toolCallId) recentInputs.set(event.toolCallId, event.input);

    // 2. Agent Loop-Breaker check.
    const decision = breaker.beforeToolCall(event.toolName, event.input);
    if (decision.action === "trip" && decision.event) {
      emitReliabilityEvent(decision.event as unknown as Record<string, unknown>);
      return { block: true, reason: decision.reason };
    }
    return undefined;
  });

  pi.on("tool_result", (event) => {
    const input = (event.toolCallId ? recentInputs.get(event.toolCallId) : undefined) ?? {};
    if (event.toolCallId) recentInputs.delete(event.toolCallId);

    // Emit command exit code telemetry for Execution Receipts when bash/powershell finishes.
    if (event.toolName === "bash" || event.toolName === "powershell") {
      const cmd = typeof (input as Record<string, unknown>)?.command === "string"
        ? String((input as Record<string, unknown>).command)
        : "";
      const details = event.details as Record<string, unknown> | undefined;
      const exitCode = typeof details?.exitCode === "number"
        ? details.exitCode
        : (event.isError ? 1 : 0);
      emitReliabilityEvent({
        type: "command-finished",
        toolName: event.toolName,
        command: cmd.slice(0, 240),
        exitCode,
        timestamp: Date.now(),
      });
    }

    const textBlock = Array.isArray(event.content)
      ? event.content.find((b): b is { type: "text"; text: string } => Boolean(b) && b.type === "text" && "text" in b && typeof b.text === "string")
      : undefined;
    const firstText = textBlock?.text ?? "";

    const decision = breaker.afterToolResult(event.toolName, input, Boolean(event.isError), String(firstText));
    if (decision.action === "trip" && decision.event) {
      emitReliabilityEvent(decision.event as unknown as Record<string, unknown>);
      return undefined;
    }
    if (decision.action === "nudge" && decision.nudgeText && Array.isArray(event.content)) {
      emitReliabilityEvent({
        type: "loop-nudge",
        kind: decision.kind,
        toolName: event.toolName,
        timestamp: Date.now(),
      });
      return {
        content: [...event.content, { type: "text" as const, text: `\n${decision.nudgeText}` }],
      };
    }
    return undefined;
  });
}
