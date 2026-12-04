import { useMemo, useSyncExternalStore } from "react";
import { usePreference } from "../settings/usePreferences.ts";
import { EMPTY_PLUGIN_SNAPSHOT, type PluginApi, type PluginSnapshot } from "./pluginTypes.ts";

export function pluginApi(): PluginApi | undefined {
  return (window as unknown as { beichen?: { plugins?: PluginApi } }).beichen?.plugins;
}

interface SnapshotState {
  snapshot: PluginSnapshot;
  loaded: boolean;
}

const LOADING_STATE: SnapshotState = { snapshot: EMPTY_PLUGIN_SNAPSHOT, loaded: false };
const UNAVAILABLE_STATE: SnapshotState = { snapshot: EMPTY_PLUGIN_SNAPSHOT, loaded: true };

// Shared per-window cache: App.tsx warms this on boot so mounting Customize reads the settled
// plugin snapshot synchronously with zero empty-state flash or command-count flicker.
let boundApi: PluginApi | undefined;
let stopHost: (() => void) | undefined;
let store: SnapshotState = LOADING_STATE;
const listeners = new Set<() => void>();
const notify = () => { for (const listener of listeners) listener(); };

// Manifest text may be { en, zh }; the resolver is its own small chunk, and until it arrives the English-first strings show.
let localize: typeof import("./localize.ts").localizeSnapshot | undefined;
void import("./localize.ts").then((module) => {
  localize = module.localizeSnapshot;
  if (boundApi) { store = { ...store }; notify(); }
}, () => undefined);

function ensureSubscribed() {
  const api = pluginApi();
  if (api === boundApi) return;
  stopHost?.();
  stopHost = undefined;
  boundApi = api;
  if (!api) {
    store = UNAVAILABLE_STATE;
    notify();
    return;
  }
  store = LOADING_STATE;
  const activeApi = api;
  const take = (next: PluginSnapshot) => {
    if (boundApi !== activeApi) return;
    store = { snapshot: next, loaded: true };
    notify();
  };
  void activeApi.list().then(take, () => {
    if (boundApi !== activeApi) return;
    store = { snapshot: store.snapshot, loaded: true };
    notify();
  });
  stopHost = activeApi.onChanged(take);
}

/** Updates the shared snapshot cache after a direct PluginManager mutation so every surface stays in sync. */
export function publishPluginSnapshot(next: PluginSnapshot) {
  store = { snapshot: next, loaded: true };
  notify();
}

function subscribe(listener: () => void) {
  ensureSubscribed();
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function getState(): SnapshotState {
  const api = pluginApi();
  if (!api) return UNAVAILABLE_STATE;
  return api === boundApi ? store : LOADING_STATE;
}

/** Snapshot plus load readiness, letting Customize defer numeric tab counts until the first snapshot settles. */
export function usePluginSnapshotState(): { snapshot: PluginSnapshot; loaded: boolean } {
  const state = useSyncExternalStore(subscribe, getState, getState);
  const [locale] = usePreference("general.locale");
  const snapshot = useMemo(() => localize ? localize(state.snapshot, locale) : state.snapshot, [state.snapshot, locale]);
  return { snapshot, loaded: state.loaded };
}

/** The current plugin snapshot, refreshed on every host change and resolved for the interface language (no reload needed). */
export function usePluginSnapshot(): PluginSnapshot {
  return usePluginSnapshotState().snapshot;
}
