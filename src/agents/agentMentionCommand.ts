import type { Locale } from "../types.ts";

export interface AgentMentionResolution {
  message: string;
  agentId?: string;
  systemPrompt?: string;
}

export interface AgentMentionContext {
  locale: Locale;
  cwd?: string;
  setToast?: (message: string | null) => void;
}

/**
 * Resolves `@agent:<id>` prompt prefixes into the active user prompt envelope.
 * Wave 3 `w3-agent-studio` replaces this seam with full Agent Studio profile resolution.
 */
export async function resolveAgentPromptPrefix(
  message: string,
  _ctx?: AgentMentionContext,
): Promise<AgentMentionResolution> {
  return { message };
}
