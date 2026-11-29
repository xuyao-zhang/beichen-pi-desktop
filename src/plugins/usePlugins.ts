import { useEffect, useMemo, useState } from "react";
import { usePreference } from "../settings/usePreferences.ts";
import { EMPTY_PLUGIN_SNAPSHOT, type PluginApi, type PluginSnapshot } from "./pluginTypes.ts";

export function pluginApi(): PluginApi | undefined {
  return (window as unknown as { beichen?: { plugins?: PluginApi } }).beichen?.plugins;
}

// Manifest text may be { en, zh }; the resolver is its own small chunk, and until it arrives the English-first strings show.
let localize: typeof import("./localize.ts").localizeSnapshot | undefined;
const localizer = import("./localize.ts").then((module) => { localize = module.localizeSnapshot; });

/** The current plugin snapshot, refreshed on every host change and resolved for the interface language (no reload needed). */
export function usePluginSnapshot(): PluginSnapshot {
  const [snapshot, setSnapshot] = useState<PluginSnapshot>(EMPTY_PLUGIN_SNAPSHOT);
  const [locale] = usePreference("general.locale");
  useEffect(() => {
    const api = pluginApi();
    let live = true;
    const take = (next: PluginSnapshot) => { if (live) setSnapshot(next); };
    void localizer.then(() => setSnapshot((current) => ({ ...current })), () => undefined);
    if (!api) return;
    void api.list().then(take, () => undefined);
    const stop = api.onChanged(take);
    return () => { live = false; stop(); };
  }, []);
  return useMemo(() => localize ? localize(snapshot, locale) : snapshot, [snapshot, locale]);
}
