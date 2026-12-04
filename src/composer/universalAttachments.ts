import type { Locale } from "../types.ts";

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

export async function pickUniversalAttachments(
  kind: "files" | "folder",
  ctx: UniversalAttachmentContext,
): Promise<UniversalAttachment[]> {
  const api = window.beichen?.documents;
  if (!api?.attachUniversal) return [];
  const paths = kind === "folder"
    ? (await api.pickFolder?.().then((folder) => (folder ? [folder] : []))) ?? []
    : (await api.pickFiles?.()) ?? [];
  if (!paths.length) return [];
  const result = await api.attachUniversal({ paths });
  if (result?.items?.length) ctx.onAttached(result.items, result.totalEstimatedTokens ?? 0);
  return result?.items ?? [];
}

export async function attachDroppedPaths(
  paths: string[],
  ctx: UniversalAttachmentContext,
): Promise<UniversalAttachment[]> {
  const api = window.beichen?.documents;
  if (!api?.attachUniversal || !paths.length) return [];
  const result = await api.attachUniversal({ paths });
  if (result?.items?.length) ctx.onAttached(result.items, result.totalEstimatedTokens ?? 0);
  return result?.items ?? [];
}

export function formatUniversalAttachmentsPrompt(items: readonly UniversalAttachment[]): string {
  if (!items.length) return "";
  return items
    .map((item) => {
      const header = `[Attached ${item.kind}: ${item.name} (~${item.estimatedTokens} tokens)]`;
      return item.content ? `${header}\n${item.content}` : header;
    })
    .join("\n\n");
}
