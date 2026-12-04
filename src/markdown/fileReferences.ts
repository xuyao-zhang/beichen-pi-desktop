export interface FileReference {
  raw: string;
  path: string;
  line?: number;
  column?: number;
}

export type TextPart =
  | { kind: "text"; text: string }
  | { kind: "file"; ref: FileReference };

const KNOWN_EXTENSIONS =
  "ts|tsx|js|jsx|mjs|cjs|mts|cts|json|css|scss|less|html|htm|md|mdx|py|rs|go|java|kt|c|cc|cpp|cxx|h|hpp|cs|rb|php|swift|sh|bash|zsh|ps1|bat|cmd|yml|yaml|toml|ini|env|sql|graphql|svg|xml|txt|vue|svelte";

// Matches relative or Windows/Unix paths with a known file extension and optional :line[:col] or #Lline.
// Requires either a path separator (`/` or `\`) or a line number suffix (`:12`) to avoid false positives on plain prose.
const FILE_REF_PATTERN = new RegExp(
  `(?<![\\w/:@.])((?:[A-Za-z]:[\\\\/]|\\.{0,2}[\\\\/])?(?:[\\w.-]+[\\\\/])+[\\w.-]+\\.(?:${KNOWN_EXTENSIONS})|[\\w.-]+\\.(?:${KNOWN_EXTENSIONS})(?=:\\d+|#L\\d+))(?::(\\d+)(?::(\\d+))?|#L(\\d+))?(?![\\w./-])`,
  "g",
);

const SINGLE_FILE_REF = new RegExp(
  `^((?:[A-Za-z]:[\\\\/]|\\.{0,2}[\\\\/])?(?:[\\w.-]+[\\\\/])*[\\w.-]+\\.(?:${KNOWN_EXTENSIONS}))(?::(\\d+)(?::(\\d+))?|#L(\\d+))?$`,
);

export function parseFileReference(text: string): FileReference | null {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 260 || /^https?:\/\//i.test(trimmed)) return null;
  const match = SINGLE_FILE_REF.exec(trimmed);
  if (!match) return null;
  const filePath = match[1];
  const lineStr = match[2] ?? match[4];
  const colStr = match[3];
  // Require either a directory separator or an explicit line number to keep plain filenames like "README.md" conservative unless anchored.
  if (!filePath.includes("/") && !filePath.includes("\\") && !lineStr) return null;
  return {
    raw: trimmed,
    path: filePath,
    line: lineStr ? Number.parseInt(lineStr, 10) : undefined,
    column: colStr ? Number.parseInt(colStr, 10) : undefined,
  };
}

export function splitFileReferences(text: string): TextPart[] {
  if (!text || (!text.includes(".") && !text.includes("/") && !text.includes("\\"))) {
    return [{ kind: "text", text }];
  }
  FILE_REF_PATTERN.lastIndex = 0;
  const parts: TextPart[] = [];
  let lastIndex = 0;
  let found = false;

  for (let match = FILE_REF_PATTERN.exec(text); match; match = FILE_REF_PATTERN.exec(text)) {
    const start = match.index;
    const raw = match[0];
    const filePath = match[1];
    // Skip URLs like https://example.com/foo.ts
    const before = text.slice(Math.max(0, start - 10), start);
    if (/(?:https?|file|mailto):\/\/$/i.test(before) || /:\/\/[^\s]*$/.test(text.slice(Math.max(0, start - 40), start))) {
      continue;
    }
    if (start > lastIndex) {
      parts.push({ kind: "text", text: text.slice(lastIndex, start) });
    }
    const lineStr = match[2] ?? match[4];
    const colStr = match[3];
    parts.push({
      kind: "file",
      ref: {
        raw,
        path: filePath,
        line: lineStr ? Number.parseInt(lineStr, 10) : undefined,
        column: colStr ? Number.parseInt(colStr, 10) : undefined,
      },
    });
    lastIndex = start + raw.length;
    found = true;
  }

  if (!found) return [{ kind: "text", text }];
  if (lastIndex < text.length) parts.push({ kind: "text", text: text.slice(lastIndex) });
  return parts;
}

export function openFileReference(ref: FileReference, onOpenFile?: (ref: FileReference) => void): void {
  if (onOpenFile) {
    onOpenFile(ref);
    return;
  }
  if (typeof window !== "undefined") {
    const event = new CustomEvent<FileReference>("beichen:open-file-reference", {
      detail: ref,
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(event);
    if (event.defaultPrevented) return;
    if (typeof window.beichen?.showItem === "function") {
      void window.beichen.showItem(ref.path);
    }
  }
}
