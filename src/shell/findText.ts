import type { AgentMessage } from "../types";
import { textFromContent } from "../messageUtils.ts";

/**
 * The text of a message as the reader sees it, for Ctrl+F. The transcript is virtualised, so the search runs over
 * this data and not only over the mounted rows; the markdown markers are removed so the occurrence counts line up
 * with the rendered text.
 */
export function plainMessageText(message: AgentMessage): string {
  if ((message.role === "branchSummary" || message.role === "compactionSummary") && typeof message.summary === "string") return message.summary;
  return plainMarkdown(textFromContent(message.content));
}

export function plainMarkdown(text: string): string {
  return text
    .replace(/^\s*(`{3,}|~{3,}).*$/gm, "")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/gm, "")
    .replace(/(\*\*|__|~~|`)/g, "")
    .replace(/(^|[\s(])[*_]+|[*_]+(?=[\s).,;:!?]|$)/g, "$1");
}
