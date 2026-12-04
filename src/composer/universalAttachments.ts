import type { Locale } from "../types";

export interface UniversalAttachmentChipProps {
  item: UniversalAttachment;
  locale: Locale;
  onRemove: (id: string) => void;
}

export interface UniversalAttachmentContext {
  locale: Locale;
  cwd?: string;
  onAttached: (items: UniversalAttachment[], totalEstimatedTokens: number) => void;
  setToast: (message: string | null) => void;
}

const KIND_LABELS: Record<Locale, Record<UniversalAttachment["kind"], string>> = {
  zh: {
    code: "代码",
    text: "文本",
    folder: "文件夹",
    csv: "表格",
    json: "数据",
    docx: "文档",
    xlsx: "工作簿",
    pdf: "PDF",
    image: "图片",
    binary: "二进制",
  },
  en: {
    code: "Code",
    text: "Text",
    folder: "Folder",
    csv: "CSV",
    json: "JSON",
    docx: "DOCX",
    xlsx: "XLSX",
    pdf: "PDF",
    image: "Image",
    binary: "Binary",
  },
};

function isCjkCodePoint(cp: number): boolean {
  return (
    (cp >= 0x3000 && cp <= 0x30ff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xac00 && cp <= 0xd7af) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xff00 && cp <= 0xffef) ||
    (cp >= 0x20000 && cp <= 0x2fa1f)
  );
}

export function estimateLocalTokens(text: string): number {
  if (!text) return 0;
  let total = 0;
  let asciiWordChars = 0;
  const flushWord = () => {
    if (asciiWordChars > 0) {
      total += Math.max(1, asciiWordChars / 3.85);
      asciiWordChars = 0;
    }
  };
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      flushWord();
      const cp = text.codePointAt(i) ?? code;
      i++;
      total += isCjkCodePoint(cp) ? 1.15 : 1.5;
      continue;
    }
    if ((code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95) {
      asciiWordChars++;
      continue;
    }
    flushWord();
    if (code === 10) total += 0.5;
    else if (code === 32 || code === 9 || code === 13) total += 0.1;
    else if (code < 128) total += 0.55;
    else if (isCjkCodePoint(code)) total += 1.1;
    else total += 0.65;
  }
  flushWord();
  return Math.max(1, Math.ceil(total));
}

export function formatEstimatedTokens(tokens: number, locale: Locale): string {
  const safe = Math.max(0, Math.round(tokens));
  const value = safe >= 10_000
    ? `${Math.round(safe / 1000)}k`
    : safe >= 1000
      ? `${(safe / 1000).toFixed(1)}k`
      : String(safe);
  return locale === "zh" ? `约 ${value} 词元` : `~${value} tokens`;
}

export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function universalAttachmentKindLabel(kind: UniversalAttachment["kind"], locale: Locale): string {
  return KIND_LABELS[locale][kind] ?? kind;
}

export function universalAttachmentErrorMessage(error: unknown, locale: Locale): string {
  const message = error instanceof Error ? error.message : String(error ?? "");
  if (message.includes("document_zip_bomb")) {
    return locale === "zh"
      ? "已拒绝压缩归档：解压比例或体积超出安全上限。"
      : "Archive rejected: compression ratio or uncompressed size exceeds safety limits.";
  }
  if (message.includes("document_path_traversal")) {
    return locale === "zh"
      ? "已拒绝附件：检测到不安全的跨目录路径。"
      : "Attachment rejected: unsafe path traversal detected.";
  }
  if (message.includes("document_archive_encrypted")) {
    return locale === "zh"
      ? "无法读取受密码保护的文档归档。"
      : "Password-protected Office archives cannot be read.";
  }
  if (message.includes("document_archive_invalid")) {
    return locale === "zh"
      ? "无法解析此文档归档，文件可能已损坏。"
      : "This document archive is malformed and could not be read.";
  }
  if (/document_(?:attachment|pdf|image)_limit\b/.test(message)) {
    return locale === "zh"
      ? "所选附件超出数量或体积限制。"
      : "The selected attachments exceed the count or size limit.";
  }
  if (/document_path_(?:invalid|unavailable)\b/.test(message)) {
    return locale === "zh"
      ? "所选路径不可访问或受安全策略保护。"
      : "The selected path is unavailable or protected by security policy.";
  }
  return locale === "zh" ? "无法附加所选文件。" : "Could not attach the selected files.";
}

function summarizeAttachedToast(items: readonly UniversalAttachment[], totalTokens: number, locale: Locale): string {
  const tokenText = formatEstimatedTokens(totalTokens, locale);
  if (locale === "zh") {
    return items.length === 1
      ? `已附加 ${items[0].name}（预估${tokenText}）`
      : `已附加 ${items.length} 项（预估${tokenText}）`;
  }
  return items.length === 1
    ? `Attached ${items[0].name} (${tokenText})`
    : `Attached ${items.length} items (${tokenText})`;
}

async function attachResolvedPaths(paths: string[], ctx: UniversalAttachmentContext): Promise<UniversalAttachment[]> {
  const api = window.beichen?.documents;
  if (!api?.attachUniversal || !paths.length) return [];
  try {
    const result = await api.attachUniversal({ paths });
    const items = result?.items ?? [];
    if (!items.length) return [];
    const totalTokens = Number.isFinite(result.totalEstimatedTokens)
      ? result.totalEstimatedTokens
      : items.reduce((sum, item) => sum + (item.estimatedTokens || 0), 0);
    ctx.onAttached(items, totalTokens);
    ctx.setToast(summarizeAttachedToast(items, totalTokens, ctx.locale));
    return items;
  } catch (error) {
    ctx.setToast(universalAttachmentErrorMessage(error, ctx.locale));
    return [];
  }
}

export async function pickUniversalAttachments(
  kind: "files" | "folder",
  ctx: UniversalAttachmentContext,
): Promise<UniversalAttachment[]> {
  const api = window.beichen?.documents;
  if (!api?.attachUniversal) return [];
  try {
    const paths = kind === "folder"
      ? (await api.pickFolder?.().then((folder) => (folder ? [folder] : []))) ?? []
      : (await api.pickFiles?.()) ?? [];
    if (!paths.length) return [];
    return await attachResolvedPaths(paths, ctx);
  } catch (error) {
    ctx.setToast(universalAttachmentErrorMessage(error, ctx.locale));
    return [];
  }
}

export async function attachDroppedPaths(
  paths: string[],
  ctx: UniversalAttachmentContext,
): Promise<UniversalAttachment[]> {
  const filtered = paths.filter((entry) => typeof entry === "string" && entry.trim().length > 0);
  if (!filtered.length) return [];
  return attachResolvedPaths(filtered, ctx);
}

export function formatUniversalAttachmentsPrompt(items: readonly UniversalAttachment[]): string {
  if (!items.length) return "";
  return items
    .map((item) => {
      const metaParts = [
        item.kind,
        item.name,
        item.summary ? item.summary : undefined,
        `~${item.estimatedTokens} tokens`,
        item.truncated ? "truncated" : undefined,
      ].filter(Boolean);
      const header = `[Attached ${metaParts.join(" | ")}]`;
      if (!item.content) return header;
      if (item.kind === "code") {
        const lang = item.summary?.split("·")[0]?.trim() || "";
        return `${header}\n\`\`\`${lang}\n${item.content}\n\`\`\``;
      }
      return `${header}\n${item.content}`;
    })
    .join("\n\n");
}
