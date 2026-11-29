import type { WorkbenchPermissionMode } from "./permissionTypes.ts";

// Pure parsers for the permission extension's cards (no copy), so the shell can use them without the approval dictionaries.
export const PLAN_TITLE = "北辰计划 · Plan";

/** A plan card's title → the stored plan artifact it shows ("北辰计划 · Plan · <id>#<revision>"). */
export function parsePlanCard(title: string | undefined) {
  if (!title?.startsWith(PLAN_TITLE)) return undefined;
  const match = /^ · ([A-Za-z\d][A-Za-z\d._-]{0,127})#(\d{1,9})$/.exec(title.slice(PLAN_TITLE.length));
  return { artifact: match ? { id: match[1], revision: Number(match[2]) } : null };
}

/** "settled <name> <allow|deny> <mode>" from the permission extension, or undefined. */
export function parseSettledApproval(text: unknown) {
  const match = typeof text === "string" ? /^settled ([a-f0-9]{24}) (allow|deny) ([a-z-]+)$/.exec(text) : null;
  return match ? { approvalId: match[1], decision: match[2] as "allow" | "deny", mode: match[3] as WorkbenchPermissionMode } : undefined;
}
