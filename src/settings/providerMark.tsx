import type { ProviderInfo } from "../types.ts";

/**
 * A monochrome mark for a provider: the first letter of its name on a neutral tile, always one grapheme so it fits
 * the tile in every language. Used by the Models page and the first-run model step; never the provider's own logo.
 */
export function providerLetters(providers: readonly Pick<ProviderInfo, "id" | "name">[]): Map<string, string> {
  const letters = new Map<string, string>();
  for (const provider of providers) {
    const first = [...provider.name.replace(/[^\p{L}\p{N}]+/gu, "")][0] ?? "?";
    letters.set(provider.id, first.toUpperCase());
  }
  return letters;
}

/** The name a person sees: no product code names, sentence case. */
export function providerDisplayName(name: string, locale: "zh" | "en") {
  if (/codex/i.test(name)) return locale === "zh" ? "OpenAI（ChatGPT 订阅）" : "OpenAI (ChatGPT plan)";
  return name.replace(/\bFor\b/g, "for");
}

export function ProviderMark({ letters }: { letters: string }) {
  return <span className="wb-provider-mark" aria-hidden="true">{letters}</span>;
}
