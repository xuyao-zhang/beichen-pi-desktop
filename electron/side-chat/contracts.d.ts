export type SideChatTurnState = "starting" | "streaming" | "stopping" | "completed" | "stopped" | "failed";
export type SideChatState = "opening" | "ready" | "starting" | "streaming" | "stopping" | "failed" | "closed";

export interface SideChatTurn {
  id: string;
  question: string;
  answer: string;
  state: SideChatTurnState;
  tool?: string;
  issue?: string;
  truncated?: boolean;
}

export interface SideChatStatus {
  id: string;
  sequence: number;
  state: SideChatState;
  issue?: string;
  sessionId?: string;
  parentSessionId?: string;
  parentLeafId?: string | null;
  parentWasBusy?: boolean;
  omittedUnsettledToolBatch?: boolean;
  inheritedMessageCount?: number;
  model?: { provider: string; modelId: string; thinkingLevel: string };
  turns: SideChatTurn[];
}

export type SideChatEvent =
  | { type: "status"; status: SideChatStatus }
  | { type: "delta"; id: string; sequence: number; turnId: string; text: string };

export interface SideChatTarget { id: string }
export type SideChatQuestion = SideChatTarget & { text: string };
