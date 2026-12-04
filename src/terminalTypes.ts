export interface TerminalCapability {
  available: boolean;
  reason?: string;
  reasonCode?: "worktree_required" | "sandbox_unavailable" | "unsupported";
  kind?: "windows-appcontainer";
  conpty?: true;
  jobObjects?: true;
  network?: "denied";
  windowsBuild?: number;
  onePerWorktree: boolean;
  wsl: { available: false; detected: boolean; reason: string };
}

export type TerminalState = "starting" | "running" | "closing" | "closed" | "interrupted" | "failed";

export interface TerminalTab {
  terminalId: string;
  sessionId: string;
  workspaceId: string;
  sessionCwd: string;
  cwd: string;
  title: string;
  columns: number;
  rows: number;
  state: TerminalState;
  updatedAt: number;
  childPid?: number;
  exitCode?: number;
}

export interface TerminalOutput {
  terminalId: string;
  sequence: number;
  output: string;
  truncated: boolean;
}

export type TerminalEvent =
  | { type: "state"; tab: TerminalTab }
  | { type: "error"; tab: TerminalTab; error: string }
  | { type: "output"; terminalId: string; sessionId: string; sessionCwd: string; sequence: number; chunk: string };

export interface TerminalApi {
  capabilities(): Promise<TerminalCapability>;
  list(): Promise<TerminalTab[]>;
  open(input?: { terminalId?: string; title?: string; columns?: number; rows?: number }): Promise<TerminalTab>;
  write(input: { terminalId: string; data: string }): Promise<boolean>;
  resize(input: { terminalId: string; columns: number; rows: number }): Promise<TerminalTab>;
  close(input: { terminalId: string }): Promise<TerminalTab>;
  output(input: { terminalId: string }): Promise<TerminalOutput>;
  onEvent(callback: (event: TerminalEvent) => void): () => void;
  bindWorktree?: () => Promise<{ ok: boolean; workspaceId?: string; sessionId?: string; error?: string }>;
}

export function activeTerminal(tab: Pick<TerminalTab, "state">) {
  return tab.state === "starting" || tab.state === "running" || tab.state === "closing";
}

export function terminalScopeMatches(value: { sessionId: string; sessionCwd: string }, sessionId: string, cwd: string) {
  const normalize = (part: string) => part.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
  return value.sessionId === sessionId && normalize(value.sessionCwd) === normalize(cwd);
}

export function terminalSize(columns: number, rows: number) {
  return { columns: Math.max(20, Math.min(240, Math.floor(columns))), rows: Math.max(4, Math.min(120, Math.floor(rows))) };
}

const encoder = new TextEncoder();
export const INPUT_QUEUE_BYTES = 256 * 1024;

export function terminalInput(data: string) {
  const bytes = encoder.encode(data).byteLength;
  if (!bytes || bytes > INPUT_QUEUE_BYTES) return undefined;
  const limit = 16 * 1024;
  const chunks: string[] = [];
  for (let offset = 0; offset < data.length;) {
    let end = Math.min(data.length, offset + limit);
    if (end < data.length && /[\uD800-\uDBFF]/.test(data[end - 1])) end--;
    chunks.push(data.slice(offset, end));
    offset = end;
  }
  return { bytes, chunks };
}
