/**
 * Local slash commands that run in the app and must never reach the model as a
 * prompt. When one cannot run right now (an attachment is pending, or the
 * surface does not offer it), the draft stays in the composer and the user is
 * told why, instead of the text being sent as an ordinary message: a private
 * /btw question must never land in the main conversation.
 */
export type LocalCommand = "btw" | "rewind" | "fork" | "branch";

export interface LocalCommandBlock {
  command: LocalCommand;
  reason: "attachments" | "unavailable";
}

const PATTERNS: Array<[LocalCommand, RegExp]> = [
  ["btw", /^\/btw(?:\s|$)/i],
  ["rewind", /^\/rewind$/i],
  ["fork", /^\/fork(?:\s|$)/i],
  ["branch", /^\/branch(?:\s|$)/i],
];

export function blockedLocalCommand(message: string, available: {
  attachments: boolean;
  sideChat: boolean;
  rewind: boolean;
  fork: boolean;
}): LocalCommandBlock | undefined {
  const text = message.trim();
  const command = PATTERNS.find(([, pattern]) => pattern.test(text))?.[0];
  if (!command) return undefined;
  const offered = command === "btw" ? available.sideChat : command === "rewind" ? available.rewind : available.fork;
  if (!offered) return { command, reason: "unavailable" };
  if (available.attachments) return { command, reason: "attachments" };
  return undefined;
}
