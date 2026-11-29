import { useCallback, useEffect, useSyncExternalStore } from "react";
import {
  DEFAULT_PREFERENCES, PREFERENCES_STORAGE_KEY, readStoredPreferences, writeStoredPreferences, type PreferenceKey, type Preferences,
} from "./preferences.ts";

/**
 * One in-memory copy of the preferences per window, kept in step with localStorage. Every component
 * that calls usePreference() re-renders when that key changes, here or in another window.
 */
let current: Preferences = readStoredPreferences();
const listeners = new Set<() => void>();
const emit = () => { for (const listener of listeners) listener(); };

// The full validators (preferenceSchema.ts) load right after start, outside the entry bundle. Until then the record
// is read with a type check per key; once they arrive every stored value is validated and anything invalid falls back.
type Schema = typeof import("./preferenceSchema.ts");
let schema: Schema | undefined;
const validated = (prefs: Preferences) => schema ? schema.sanitizePreferences(prefs) : prefs;
export const preferencesValidated: Promise<void> = import("./preferenceSchema.ts").then((module) => {
  schema = module;
  const next = module.sanitizePreferences(current);
  if (JSON.stringify(next) !== JSON.stringify(current)) { current = next; emit(); }
}, () => undefined);

/** Before the validators load, a write must at least keep the type of the default. */
function valid(key: PreferenceKey, value: unknown) {
  if (schema) return schema.isValidPreference(key, value);
  const fallback = DEFAULT_PREFERENCES[key];
  return Array.isArray(fallback) ? Array.isArray(value) : value !== null && typeof value === typeof fallback;
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key !== PREFERENCES_STORAGE_KEY && event.key !== null) return;
    current = validated(readStoredPreferences());
    emit();
  });
}

export function getPreferences(): Preferences {
  return current;
}

export function setPreference<K extends PreferenceKey>(key: K, value: Preferences[K]) {
  if (!valid(key, value)) throw new Error(`Invalid value for ${key}`);
  if (JSON.stringify(current[key]) === JSON.stringify(value)) return;
  current = { ...current, [key]: value };
  writeStoredPreferences(current);
  emit();
}

/** Applies several values at once (a layout preset, a reset), notifying once. Invalid values are skipped. */
export function setPreferences(patch: Partial<Preferences>) {
  const next = { ...current };
  for (const [key, value] of Object.entries(patch) as [PreferenceKey, unknown][]) {
    if (valid(key, value)) (next as unknown as Record<string, unknown>)[key] = value;
  }
  current = next;
  writeStoredPreferences(current);
  emit();
}

export function subscribePreferences(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function usePreferences(): Preferences {
  return useSyncExternalStore(subscribePreferences, getPreferences, getPreferences);
}

export function usePreference<K extends PreferenceKey>(key: K): [Preferences[K], (value: Preferences[K]) => void] {
  const value = useSyncExternalStore(subscribePreferences, () => current[key], () => current[key]);
  const update = useCallback((next: Preferences[K]) => setPreference(key, next), [key]);
  return [value, update];
}

/** Tracks a media query such as "(prefers-color-scheme: dark)". */
export function useMediaQuery(query: string) {
  const subscribe = useCallback((listener: () => void) => {
    const list = window.matchMedia?.(query);
    list?.addEventListener("change", listener);
    return () => list?.removeEventListener("change", listener);
  }, [query]);
  return useSyncExternalStore(subscribe, () => window.matchMedia?.(query).matches ?? false, () => false);
}

/** Re-reads storage when the window regains focus, in case a storage event was missed while it slept. */
export function usePreferencesResync() {
  useEffect(() => {
    const resync = () => {
      const stored = validated(readStoredPreferences());
      if (JSON.stringify(stored) !== JSON.stringify(current)) { current = stored; emit(); }
    };
    window.addEventListener("focus", resync);
    return () => window.removeEventListener("focus", resync);
  }, []);
}
