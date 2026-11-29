import { useEffect, useState } from "react";
import { EMPTY_PLUGIN_SNAPSHOT, type PluginApi, type PluginSnapshot } from "./pluginTypes.ts";

export function pluginApi(): PluginApi | undefined {
  return (window as unknown as { beichen?: { plugins?: PluginApi } }).beichen?.plugins;
}

/** The current plugin snapshot, refreshed whenever the main process reports a change. */
export function usePluginSnapshot(): PluginSnapshot {
  const [snapshot, setSnapshot] = useState<PluginSnapshot>(EMPTY_PLUGIN_SNAPSHOT);
  useEffect(() => {
    const api = pluginApi();
    if (!api) return;
    let live = true;
    void api.list().then((next) => { if (live) setSnapshot(next); }).catch(() => undefined);
    const stop = api.onChanged((next) => { if (live) setSnapshot(next); });
    return () => { live = false; stop(); };
  }, []);
  return snapshot;
}
