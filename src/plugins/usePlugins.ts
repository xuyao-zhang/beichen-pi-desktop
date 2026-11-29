import { useEffect, useMemo, useState } from "react";
import { usePreference } from "../settings/usePreferences.ts";
import { EMPTY_PLUGIN_SNAPSHOT, type PluginApi, type PluginSnapshot } from "./pluginTypes.ts";

export function pluginApi(): PluginApi | undefined {
  return (window as unknown as { beichen?: { plugins?: PluginApi } }).beichen?.plugins;
}

type Localize = typeof import("./localize.ts").localizeSnapshot;
let localize: Localize | undefined;
const localizer = import("./localize.ts").then((module) => { localize = module.localizeSnapshot; return localize; });

/**
 * The current plugin snapshot, refreshed whenever the main process reports a change, with manifest text
 * resolved for the interface language (a language switch re-renders it; no reload). The resolver is a
 * small separate chunk; until it arrives the English-first strings are shown.
 */
export function usePluginSnapshot(): PluginSnapshot {
  const [snapshot, setSnapshot] = useState<PluginSnapshot>(EMPTY_PLUGIN_SNAPSHOT);
  const [ready, setReady] = useState(Boolean(localize));
  const [locale] = usePreference("general.locale");
  useEffect(() => {
    if (!ready) void localizer.then(() => setReady(true), () => undefined);
    const api = pluginApi();
    if (!api) return;
    let live = true;
    void api.list().then((next) => { if (live) setSnapshot(next); }).catch(() => undefined);
    const stop = api.onChanged((next) => { if (live) setSnapshot(next); });
    return () => { live = false; stop(); };
  }, []);
  return useMemo(() => ready && localize ? localize(snapshot, locale) : snapshot, [snapshot, locale, ready]);
}
