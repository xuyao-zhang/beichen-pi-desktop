import { lazy, Suspense, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ComponentType, type KeyboardEvent } from "react";
import { ArrowUpRight, Bot, Cpu, Info, Keyboard, LayoutPanelLeft, Palette, Puzzle, Search, SlidersHorizontal, X } from "lucide-react";
import { withDeferredCopy } from "./deferredCopy";
import { eagerLazy } from "./eagerLazy.ts";
import { holdDialogFocus, trapTabKey } from "../dialogFocus";
import { SHORTCUT_SEARCH_SYNONYMS, unifyZhGlossary, WORKBENCH_SHORTCUTS } from "../keyboard/keymapTable.ts";
import { SHORTCUT_COPY } from "../keyboard/keymapTools.ts";
import {
  copyOf, PAGE_COPY, resolveSettingsTab, searchSettings, SETTINGS_CATALOG, SETTINGS_PAGES, type SearchableEntry, type SettingsPageId,
} from "../settings/catalog.ts";
import type { SettingsPageProps, SettingsPanelProps } from "../settings/pageTypes.ts";
import { pluginApi } from "../plugins/usePlugins.ts";
import "../settings/settings.css";

export type { SettingsPanelProps } from "../settings/pageTypes.ts";

// Settings is not first-paint UI: App.tsx loads this module on demand, and each page is its own chunk.
type PageId = SettingsPageId;
const PAGES: Record<PageId, ComponentType<SettingsPageProps>> = {
  general: eagerLazy(() => import("../settings/pages/GeneralPage.tsx").then((m) => m.default)),
  appearance: lazy(() => import("../settings/pages/AppearancePage.tsx")),
  layout: lazy(() => import("../settings/pages/LayoutPage.tsx")),
  models: lazy(() => import("../settings/pages/ModelsPage.tsx")),
  agent: lazy(() => import("../settings/pages/AgentPage.tsx")),
  keyboard: lazy(() => import("../settings/pages/KeyboardPage.tsx")),
  about: lazy(() => import("../settings/pages/AboutPage.tsx")),
  plugins: lazy(() => import("../settings/pages/PluginsPage.tsx")),
};

const ICONS: Record<SettingsPageId, typeof Palette> = {
  general: SlidersHorizontal, appearance: Palette, layout: LayoutPanelLeft, models: Cpu, agent: Bot, keyboard: Keyboard, about: Info,
  plugins: Puzzle,
};

const NAV_PAGES = SETTINGS_PAGES.filter((page) => page !== "plugins");

/** Search covers every setting and every shortcut (by name and by its keys). */
const SEARCH_ENTRIES: SearchableEntry[] = [
  ...SETTINGS_CATALOG,
  ...WORKBENCH_SHORTCUTS.map((binding) => {
    const raw = SHORTCUT_COPY[binding.id].label;
    return {
      id: `shortcut.${binding.id}`,
      page: "keyboard" as const,
      label: { zh: unifyZhGlossary(raw.zh), en: raw.en },
      keywords: `shortcut 快捷键 ${SHORTCUT_SEARCH_SYNONYMS[binding.id] ?? ""}`.trim(),
      extra: binding.chords.map((chord) => [chord.mod ? "ctrl" : "", chord.alt ? "alt" : "", chord.shift ? "shift" : "", chord.key ?? ""].join(" ")).join(" "),
    };
  }),
];

const COPY = {
  zh: { title: "设置", close: "关闭设置", search: "搜索设置", noResults: "没有找到匹配的设置。", nav: "设置页面", plugins: "插件与扩展", loading: "正在打开…" },
  en: { title: "Settings", close: "Close settings", search: "Search settings", noResults: "No settings match.", nav: "Settings pages", plugins: "Plugins and extensions", loading: "Opening…" },
} as const;

/**
 * Plugins live in Customize. With the plugin host present, Customize (E3's overlay or the shell's page) listens for
 * "beichen:open-customize"; without it, Settings shows its own Plugins page so nothing becomes unreachable.
 */
function customizeOpener(props: SettingsPanelProps) {
  if (props.onOpenCustomize) return props.onOpenCustomize;
  if (!pluginApi()) return undefined;
  return () => window.dispatchEvent(new CustomEvent("beichen:open-customize", { detail: { tab: "plugins" } }));
}

/** Scrolls to a setting once its page has rendered, focuses its control and flashes the row. */
function revealSetting(root: HTMLElement | null, id: string, attempt = 0) {
  const row = root?.querySelector<HTMLElement>(`[data-setting="${CSS.escape(id)}"]`);
  if (!row) {
    if (attempt < 120) requestAnimationFrame(() => revealSetting(root, id, attempt + 1));
    return;
  }
  row.scrollIntoView({ block: "center" });
  row.classList.remove("is-highlighted");
  void row.offsetWidth;
  row.classList.add("is-highlighted");
  window.setTimeout(() => row.classList.remove("is-highlighted"), 1800);
  const control = row.querySelector<HTMLElement>(".wb-setting-control button:not(:disabled), .wb-setting-control input:not(:disabled), .wb-setting-control select:not(:disabled), button:not(:disabled), input:not(:disabled)");
  control?.focus({ preventScroll: true });
}

/**
 * The Settings center: a full-window layer under the title bar with a 220 px navigation column (search on top) and
 * a 720 px content column. Esc closes it; Ctrl+, opens it (src/keyboard/workbenchKeymap.ts).
 */
export default function SettingsPanel(props: SettingsPanelProps) {
  const text = COPY[props.locale];
  const tt = withDeferredCopy(props.locale, props.t);
  const resolved = resolveSettingsTab(props.activeTab);
  const page: PageId = resolved.page;
  const [query, setQuery] = useState("");
  const [top, setTop] = useState<number | undefined>(() =>
    typeof document === "undefined"
      ? undefined
      : Math.round(document.querySelector(".shell-titlebar, .titlebar")?.getBoundingClientRect().bottom ?? 0) || undefined,
  );
  const content = useRef<HTMLDivElement>(null);
  const searchBox = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const mac = props.platform === "darwin";
  const results = useMemo(() => searchSettings(query, SEARCH_ENTRIES), [query]);

  // The layer starts below the title bar, which stays usable (window controls, drag region).
  useLayoutEffect(() => {
    const measure = () => {
      const next = Math.round(document.querySelector(".shell-titlebar, .titlebar")?.getBoundingClientRect().bottom ?? 0) || undefined;
      setTop((current) => (current === next ? current : next));
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);
  // An old tab id (safety, context, web, guide, performance) lands on its section.
  useEffect(() => {
    if (resolved.anchor) revealSetting(content.current, resolved.anchor);
    else content.current?.scrollTo({ top: 0 });
  }, [props.activeTab, resolved.anchor]);
  // "plugins" belongs to Customize when the shell has it.
  useEffect(() => {
    const open = customizeOpener(props);
    if (props.activeTab === "plugins" && open) { open(); props.setActiveTab("general"); props.onClose(); }
  }, [props]);

  if (!props.open) return null;

  const go = (next: PageId) => { setQuery(""); props.setActiveTab(next); };
  const jump = (entry: SearchableEntry) => {
    setQuery("");
    props.setActiveTab(entry.page);
    requestAnimationFrame(() => revealSetting(content.current, entry.id));
  };
  const onSearchKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" && results[0]) { event.preventDefault(); jump(results[0]); }
    if (event.key === "ArrowDown" && results.length) {
      event.preventDefault();
      event.currentTarget.closest("nav")?.querySelector<HTMLButtonElement>(".wb-settings-result")?.focus();
    }
    if (event.key === "Escape" && query) { event.preventDefault(); event.stopPropagation(); setQuery(""); }
  };
  const onResultKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const all = [...(event.currentTarget.closest("nav")?.querySelectorAll<HTMLButtonElement>(".wb-settings-result") ?? [])];
    const index = all.indexOf(event.currentTarget) + (event.key === "ArrowDown" ? 1 : -1);
    (index < 0 ? searchBox.current : all[Math.min(index, all.length - 1)])?.focus();
  };
  const openPlugins = () => {
    const open = customizeOpener(props);
    if (open) { open(); props.onClose(); } else go("plugins");
  };
  const Page = PAGES[page];
  const grouped = NAV_PAGES.map((id) => ({ id, entries: results.filter((entry) => entry.page === id) })).filter((group) => group.entries.length);
  const pageTitle = page === "plugins" ? text.plugins : copyOf(PAGE_COPY[page].title, props.locale);

  return (
    <div className="settings-layer wb-settings-layer" style={top ? { top } : undefined}
      onKeyDown={(event) => {
        if (trapTabKey(event, event.currentTarget.querySelector<HTMLElement>(".wb-settings"))) return;
        if (event.key !== "Escape" || event.nativeEvent.isComposing || event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        props.onClose();
      }}>
      <section className="settings-panel wb-settings" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} ref={holdDialogFocus}
        data-page={page}>
        <nav className="wb-settings-nav" aria-label={text.nav}>
          <label className="wb-search-field wb-settings-search">
            <Search size={14} strokeWidth={1.75} aria-hidden="true" />
            <input ref={searchBox} type="search" role="searchbox" value={query} placeholder={text.search} aria-label={text.search}
              onChange={(event) => setQuery(event.currentTarget.value)} onKeyDown={onSearchKey} />
          </label>
          {query.trim() ? (
            <div className="wb-settings-results" role="list" aria-live="polite">
              {grouped.map((group) => (
                <div key={group.id} role="group" aria-label={copyOf(PAGE_COPY[group.id].title, props.locale)}>
                  <div className="wb-settings-results-title">{copyOf(PAGE_COPY[group.id].title, props.locale)}</div>
                  {group.entries.slice(0, 12).map((entry) => (
                    <button key={entry.id} type="button" role="listitem" className="wb-settings-result" data-result={entry.id}
                      onClick={() => jump(entry)} onKeyDown={onResultKey}>
                      <span>{copyOf(entry.label, props.locale)}</span>
                      {entry.description ? <small>{copyOf(entry.description, props.locale)}</small> : null}
                    </button>
                  ))}
                </div>
              ))}
              {grouped.length ? null : <p className="wb-settings-empty" role="status">{text.noResults}</p>}
            </div>
          ) : (
            <div className="wb-settings-pages">
              {NAV_PAGES.map((id) => {
                const Icon = ICONS[id];
                return (
                  <button key={id} type="button" className="wb-settings-nav-row wb-selectable" data-page={id}
                    aria-current={page === id ? "page" : undefined} onClick={() => go(id)}>
                    <Icon size={16} strokeWidth={1.75} aria-hidden="true" />
                    <span>{copyOf(PAGE_COPY[id].title, props.locale)}</span>
                  </button>
                );
              })}
              <div className="wb-settings-nav-separator" role="separator" />
              <button type="button" className="wb-settings-nav-row wb-selectable" data-page="plugins"
                aria-current={page === "plugins" ? "page" : undefined} onClick={openPlugins}>
                <Puzzle size={16} strokeWidth={1.75} aria-hidden="true" />
                <span>{text.plugins}</span>
                <ArrowUpRight size={12} strokeWidth={1.75} className="wb-settings-nav-external" aria-hidden="true" />
              </button>
            </div>
          )}
        </nav>
        <div className="wb-settings-content" ref={content}>
          <div className="wb-settings-topbar">
            <button type="button" className="wb-icon-btn wb-settings-close" aria-label={text.close} title={text.close} onClick={props.onClose}>
              <X size={16} strokeWidth={1.75} aria-hidden="true" />
            </button>
          </div>
          <div className="wb-settings-column" key={page}>
            <header className="wb-settings-header">
              <h2 id={titleId}>{pageTitle}</h2>
              <span className="wb-visually-hidden">{text.title}</span>
            </header>
            <Suspense fallback={<p className="wb-settings-empty" role="status">{text.loading}</p>}>
              <Page {...props} tt={tt} mac={mac} />
            </Suspense>
          </div>
        </div>
      </section>
    </div>
  );
}
