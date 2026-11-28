// Diff adapter over the shared review tokenizer (src/syntaxTokens.ts). The
// virtualized Diff only ever tokenizes the rows it mounts, and the
// concatenated token text is always the original line.

import { fileLanguage, tokenizeLine, type LexState, type SyntaxLanguage, type SyntaxToken } from "./syntaxTokens.ts";

export { tokenizeLine, type LexState, type SyntaxKind, type SyntaxToken } from "./syntaxTokens.ts";
export type DiffLanguage = SyntaxLanguage;
export const diffLanguage = fileLanguage;

interface Sequenced { kind: "add" | "remove" | "context" | "note"; text: string }

/**
 * Lazily tracks the lexical state at the start of every Diff line. Removed
 * lines continue the old side and added lines the new side; context lines
 * advance both, so a block comment opened on one side does not leak into the
 * other. Rows are only tokenized when they are mounted.
 */
export class DiffSyntax {
  readonly language: DiffLanguage | undefined;
  private readonly progress = new WeakMap<readonly Sequenced[], { index: number; old: LexState; next: LexState }>();
  private readonly cache = new WeakMap<Sequenced, SyntaxToken[]>();

  constructor(file: string) {
    this.language = diffLanguage(file);
  }

  tokens(lines: readonly Sequenced[], line: Sequenced): SyntaxToken[] | undefined {
    const language = this.language;
    if (!language || line.kind === "note") return undefined;
    const cached = this.cache.get(line);
    if (cached) return cached;
    let entry = this.progress.get(lines);
    if (!entry) this.progress.set(lines, entry = { index: 0, old: 0, next: 0 });
    // Every earlier line is already cached, so the target is at or after the scan position.
    const target = lines.indexOf(line, entry.index);
    if (target === -1) return tokenizeLine(line.text, language).tokens;
    while (entry.index <= target) {
      const current = lines[entry.index];
      entry.index += 1;
      if (current.kind === "note") continue;
      const start = current.kind === "remove" ? entry.old : entry.next;
      const result = tokenizeLine(current.text, language, start);
      this.cache.set(current, result.tokens);
      if (current.kind === "remove") entry.old = result.state;
      else if (current.kind === "add") entry.next = result.state;
      else {
        entry.old = entry.old === start ? result.state : tokenizeLine(current.text, language, entry.old).state;
        entry.next = result.state;
      }
    }
    return this.cache.get(line);
  }
}
