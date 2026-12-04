import type { ProviderInfo } from "../types.ts";

/** True when a provider is usable in the picker: already connected, or exposes at least one model. */
export function isUsableProvider(provider: Pick<ProviderInfo, "ready" | "modelCount">): boolean {
  return Boolean(provider.ready) || provider.modelCount > 0;
}

/** Splits providers into usable ones for the primary picker and 0-model inactive providers for disclosure. */
export function partitionProviders<T extends Pick<ProviderInfo, "ready" | "modelCount">>(
  providers: readonly T[],
): { active: T[]; empty: T[] } {
  const active: T[] = [];
  const empty: T[] = [];
  for (const provider of providers) {
    if (isUsableProvider(provider)) active.push(provider);
    else empty.push(provider);
  }
  return { active, empty };
}
