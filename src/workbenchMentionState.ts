import type { IndexHit } from "../electron/indexing/contracts";

export interface WorkbenchReference {
  id: string;
  scopeKey: string;
  token: string;
  start: number;
  end: number;
  target: IndexHit;
}

export interface WorkbenchMentionDraft {
  text: string;
  references: WorkbenchReference[];
}

export interface MentionRange { start: number; end: number; query: string }

const BOUNDARY = /[\s([{,:]/u;
const BARE_END = /[\s@[{\]})(),;!?"]/u;
const LIMIT = 150;

function validReference(text: string, reference: WorkbenchReference, scopeKey: string) {
  return reference.scopeKey === scopeKey && reference.start >= 0 && reference.end > reference.start &&
    text.slice(reference.start, reference.end) === reference.token;
}

export function verifiedReferences(draft: WorkbenchMentionDraft, scopeKey: string): WorkbenchReference[] {
  return draft.references.filter((reference) => validReference(draft.text, reference, scopeKey));
}

function quotedEnd(text: string, from: number) {
  for (let at = from; at < text.length; at++) {
    const char = text[at];
    if (char === "\r" || char === "\n") return { end: at, closed: false };
    if (char === "\\" && (text[at + 1] === "\\" || text[at + 1] === '"')) { at++; continue; }
    if (char === '"') return { end: at + 1, closed: true };
  }
  return { end: text.length, closed: false };
}

export function locateMention(draft: WorkbenchMentionDraft, start: number, end: number, scopeKey: string): MentionRange | undefined {
  const text = draft.text;
  if (start !== end || !Number.isInteger(start) || start < 1 || start > text.length) return undefined;
  const references = verifiedReferences(draft, scopeKey);
  const line = Math.max(text.lastIndexOf("\n", start - 1), text.lastIndexOf("\r", start - 1));
  const from = Math.max(line + 1, start - LIMIT - 2);
  for (let at = from; at < start; at++) {
    if (text[at] !== "@" || (at > 0 && !BOUNDARY.test(text[at - 1]))) continue;
    if (references.some((reference) => reference.start === at && start <= reference.end)) return undefined;

    const isQuoted = text[at + 1] === '"';
    let tokenEnd = at + 1;
    if (isQuoted) {
      const quoted = quotedEnd(text, at + 2);
      tokenEnd = quoted.end;
      if (start > tokenEnd) { at = tokenEnd - 1; continue; }
      const contentEnd = quoted.closed ? tokenEnd - 1 : tokenEnd;
      const query = text.slice(at + 2, Math.min(start, contentEnd)).replace(/\\(["\\])/g, "$1");
      return query.length <= LIMIT ? { start: at, end: tokenEnd, query } : undefined;
    }
    while (tokenEnd < text.length && !BARE_END.test(text[tokenEnd])) tokenEnd++;
    if (start > tokenEnd) { at = tokenEnd - 1; continue; }
    const query = text.slice(at + 1, start);
    return query.length <= LIMIT ? { start: at, end: tokenEnd, query } : undefined;
  }
  return undefined;
}

export function reconcileReferences(
  previous: WorkbenchMentionDraft, text: string, scopeKey: string,
): WorkbenchMentionDraft {
  const old = previous.text;
  let prefix = 0;
  const common = Math.min(old.length, text.length);
  while (prefix < common && old[prefix] === text[prefix]) prefix++;
  let suffix = 0;
  while (suffix < common - prefix && old[old.length - 1 - suffix] === text[text.length - 1 - suffix]) suffix++;
  const oldEnd = old.length - suffix;
  const shift = text.length - old.length;
  const references = verifiedReferences(previous, scopeKey).flatMap((reference) => {
    const next = reference.end <= prefix ? reference
      : reference.start >= oldEnd ? { ...reference, start: reference.start + shift, end: reference.end + shift } : undefined;
    return next && validReference(text, next, scopeKey) ? [next] : [];
  });
  return { text, references };
}

function tokenFor(target: IndexHit) {
  if (target.kind === "session") return "@" + target.sessionId;
  const value = target.kind === "file" || target.kind === "directory" ? target.path : target.label;
  const safe = value.replace(/[\x00-\x1f\x7f]/g, " ").trim();
  return BARE_END.test(safe) || safe.includes("\\") ? "@" + JSON.stringify(safe) : "@" + safe;
}

export function replaceMention(
  draft: WorkbenchMentionDraft, range: MentionRange, target: IndexHit, scopeKey: string, referenceId: string,
): { draft: WorkbenchMentionDraft; caret: number } {
  const token = tokenFor(target);
  const before = draft.text.slice(0, range.start);
  const after = draft.text.slice(range.end);
  const separator = !after || !/^[\s)\]},;.!?:]/u.test(after) ? " " : "";
  const inserted = before + token + separator + after;
  const affected = verifiedReferences(draft, scopeKey).filter((reference) => reference.end <= range.start || reference.start >= range.end);
  const shift = token.length + separator.length - (range.end - range.start);
  const remaining = affected.map((reference) => reference.start >= range.end
    ? { ...reference, start: reference.start + shift, end: reference.end + shift } : reference);
  const reference = { id: referenceId, scopeKey, target, token, start: range.start, end: range.start + token.length };
  return { draft: { text: inserted, references: [...remaining, reference].sort((left, right) => left.start - right.start) },
    caret: range.start + token.length + separator.length };
}

export function mentionKey(scopeKey: string, range: MentionRange) {
  return JSON.stringify([scopeKey, range.start, range.end, range.query]);
}
