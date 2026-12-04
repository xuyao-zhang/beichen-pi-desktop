import type { Locale, ModelInfo, ProviderInfo } from "../types.ts";

export interface ModelRouterSectionProps {
  locale: Locale;
  providers: ProviderInfo[];
  models: ModelInfo[];
  activeProvider?: string;
  activeModelId?: string;
}

export default function ModelRouterSection(_props: ModelRouterSectionProps) {
  return null;
}
