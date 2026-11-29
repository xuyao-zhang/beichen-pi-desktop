import { useCallback, useEffect, useSyncExternalStore } from "react";
import {
  PREFERENCES_STORAGE_KEY, isValidPreference, readStoredPreferences, writeStoredPreferences,
  type PreferenceKey, type Preferences,
} from "./preferences.ts";

/**
 * One in-memory copy of the preferences per window, kept in step with localStorage. Every component
 * that calls usePreference() re-renders when that key changes, here or in another window.
 */
let current: Preferences = readStoredPreferences();
const listeners = new Set<() => void>();
const emit = () => { for (const listener of listeners) listener(); };

if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key !== PREFERENCES_STORAGE_KEY && event.key !== null) return;
    current = readStoredPreferences();
    emit();
  });
}

export function getPreferences(): Preferences {
  return current;
}

export function setPreference<K extends PreferenceKey>(key: K, value: Preferences[K]) {
  if (!isValidPreference(key, value)) throw new Error(`Invalid value for ${key}`);
  if (JSON.stringify(current[key]) === JSON.stringify(value)) return;
  current = { ...current, [key]: value };
  writeStoredPreferences(current);
  emit();
}

/** Applies several values at once (a layout preset, a reset), notifying once. Invalid values are skipped. */
export function setPreferences(patch: Partial<Preferences>) {
  const next = { ...current };
  for (const [key, value] of Object.entries(patch) as [PreferenceKey, unknown][]) {
    if (isValidPreference(key, value)) (next as unknown as Record<string, unknown>)[key] = value;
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
      const stored = readStoredPreferences();
      if (JSON.stringify(stored) !== JSON.stringify(current)) { current = stored; emit(); }
    };
    window.addEventListener("focus", resync);
    return () => window.removeEventListener("focus", resync);
  }, []);
}
