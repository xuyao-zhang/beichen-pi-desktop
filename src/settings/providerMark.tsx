import type { ProviderInfo } from "../types.ts";

/**
 * A monochrome mark for a provider: its initial on a neutral tile. When two providers in the same list start with
 * the same letter, the later ones take two letters, so every mark in a list is distinct. Used by the Models page and
 * the first-run model step; never the provider's own logo.
 */
export function providerLetters(providers: readonly Pick<ProviderInfo, "id" | "name">[]): Map<string, string> {
  const letters = new Map<string, string>();
  const taken = new Set<string>();
  for (const provider of providers) {
    const word = provider.name.replace(/[^\p{L}\p{N}]+/gu, "");
    let length = 1;
    let mark = word.slice(0, length);
    while (taken.has(mark.toLowerCase()) && length < word.length) { length += 1; mark = word.slice(0, length); }
    if (taken.has(mark.toLowerCase())) mark = `${mark}${letters.size}`;
    taken.add(mark.toLowerCase());
    letters.set(provider.id, mark.length > 1 ? mark[0].toUpperCase() + mark.slice(1).toLowerCase() : mark.toUpperCase());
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
