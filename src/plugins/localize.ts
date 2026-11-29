import type { LocalizedText, PluginSnapshot } from "./pluginTypes.ts";

/** The text for this locale: the requested language, then English, then Chinese, then the plain string. */
export function localizedText(value: LocalizedText | undefined, locale: "en" | "zh", fallback = ""): string {
  if (typeof value === "string") return value;
  return value?.[locale] ?? value?.en ?? value?.zh ?? fallback;
}

type Item = { i18n?: Partial<Record<string, LocalizedText>> };
function pick<T extends Item>(item: T, locale: "en" | "zh", ...fields: (keyof T & string)[]): T {
  if (!item.i18n) return item;
  const next = { ...item } as Record<string, unknown>;
  for (const field of fields) if (item.i18n[field] !== undefined) next[field] = localizedText(item.i18n[field], locale, String(item[field] ?? ""));
  return next as T;
}

/** The snapshot with every display string resolved for the locale (manifest text may carry { en, zh }). */
export function localizeSnapshot(snapshot: PluginSnapshot, locale: "en" | "zh"): PluginSnapshot {
  return {
    ...snapshot,
    plugins: snapshot.plugins.map((plugin) => ({ ...pick(plugin, locale, "name", "description"),
      ...(plugin.inventory ? { inventory: plugin.inventory.map((item) => pick(item, locale, "label")) } : {}) })),
    themes: snapshot.themes.map((theme) => pick(theme, locale, "label")),
    commands: snapshot.commands.map((command) => pick(command, locale, "title", "description")),
    settings: snapshot.settings.map((setting) => pick(setting, locale, "title", "description")),
  };
}
