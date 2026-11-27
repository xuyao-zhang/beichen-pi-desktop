import type { SideChatEvent, SideChatStatus } from "../electron/side-chat/contracts";

export function acceptSideChatStatus(previous: SideChatStatus, next: SideChatStatus) {
  if (next.id !== previous.id || next.sequence <= previous.sequence ||
    (previous.parentSessionId && next.parentSessionId !== previous.parentSessionId)) return previous;
  return next;
}

export function applySideChatEvent(previous: SideChatStatus, event: SideChatEvent): { status: SideChatStatus; refresh?: true } {
  if (event.type === "status") return { status: acceptSideChatStatus(previous, event.status) };
  if (event.id !== previous.id || event.sequence <= previous.sequence) return { status: previous };
  if (event.sequence !== previous.sequence + 1) return { status: previous, refresh: true };
  const turn = previous.turns.find(({ id }) => id === event.turnId);
  if (!turn || (turn.state !== "starting" && turn.state !== "streaming" && turn.state !== "stopping")) {
    return { status: previous, refresh: true };
  }
  return {
    status: { ...previous, sequence: event.sequence, turns: previous.turns.map((item) =>
      item === turn ? { ...item, answer: item.answer + event.text } : item) },
  };
}
