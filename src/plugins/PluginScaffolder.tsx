import type { Locale } from "../types.ts";

export interface PluginScaffolderProps {
  locale: Locale;
  onCreated?: (pluginId: string) => void;
}

export default function PluginScaffolder(_props: PluginScaffolderProps) {
  return null;
}
