/**
 * Command center scopes. Tab / Shift+Tab cycles them; a leading ">" limits the list to actions and a
 * leading "#" to sessions, the prefixes other command palettes use.
 */
export type CommandScope = "all" | "actions" | "sessions" | "files" | "settings" | "worktrees";

/** The scope chips, in Tab order (round B: All / Sessions / Commands / Files / Settings). Worktree checkouts list under All. */
export const COMMAND_SCOPES: readonly CommandScope[] = ["all", "sessions", "actions", "files", "settings"];

const PREFIXES: Record<string, CommandScope> = { ">": "actions", "#": "sessions" };

/** The scope a typed prefix selects (if any) and the search text without it. */
export function parseCommandQuery(query: string): { scope?: CommandScope; text: string } {
  const scope = PREFIXES[query.trimStart().charAt(0)];
  return scope ? { scope, text: query.trimStart().slice(1).trimStart() } : { text: query };
}

export function nextCommandScope(current: CommandScope, step: 1 | -1): CommandScope {
  const index = COMMAND_SCOPES.indexOf(current);
  return COMMAND_SCOPES[(index + COMMAND_SCOPES.length + step) % COMMAND_SCOPES.length];
}
