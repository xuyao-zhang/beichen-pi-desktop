"use strict";

// Page scripts for the round-4 Polaris shell, shared by the desktop tests. Each function returns source text
// for webContents.executeJavaScript (or a test's js() helper); async ones resolve when the UI has settled.
//
// - setPreference: writes the preferences store the way another window would (storage event), which is
//   how a test switches theme or language now that those toggles live in Settings.
// - openPanel: opens an inspector pane by its visible label through the tab strip or the "+" launcher.
// - openView: Code / Chat from the sidebar views; Missions / Workflows / Automations through Agents and its tabs.
// - sessionMenu: opens a session row's ⋯ menu and picks an item.

const quote = (value) => JSON.stringify(value);

const waitFor = `const waitFor = async (test, label, timeout = 8000) => {
  const started = performance.now();
  for (;;) { const value = test(); if (value) return value; if (performance.now() - started > timeout) throw new Error("timed out: " + label);
    await new Promise((resolve) => setTimeout(resolve, 40)); }
};
const visible = (node) => Boolean(node && node.getClientRects().length);
const byText = (selector, pattern) => [...document.querySelectorAll(selector)].find((node) => visible(node) && pattern.test(node.textContent.trim()));`;

function setPreference(key, value) {
  return `(() => {
    const k = "beichen-preferences-v2";
    // The first write must carry what the store read from the legacy keys, as the app's own writer does.
    const saved = localStorage.getItem(k);
    const stored = saved ? JSON.parse(saved) : {};
    {
      // Keys not written yet: the store's values came from defaults, legacy keys or a capture override; keep what is showing.
      const shell = document.querySelector(".app-shell");
      if (!("general.locale" in stored)) stored["general.locale"] = shell?.classList.contains("locale-en") ? "en" : "zh";
      const theme = [...(shell?.classList ?? [])].find((name) => name.startsWith("theme-") && name !== "theme-cream")?.slice(6)
        ?? (shell?.dataset.workbenchTone === "parchment" ? "paper" : "codex");
      if (!("appearance.theme" in stored)) stored["appearance.theme"] = theme;
    }
    stored[${quote(key)}] = ${quote(value)};
    localStorage.setItem(k, JSON.stringify(stored));
    window.dispatchEvent(new StorageEvent("storage", { key: k }));
    return true;
  })()`;
}

/**
 * Switches the language and resolves once the shell shows it: the document language, the .locale-xx class and two
 * painted frames. The Chinese screenshots of the Polaris shell must be taken after this, not right after the write.
 */
function setLanguage(locale) {
  const lang = locale === "zh" ? "zh-CN" : "en";
  return `(async () => {
    ${waitFor}
    ${setPreference("general.locale", locale)};
    await waitFor(() => document.documentElement.lang === ${quote(lang)} && document.querySelector(".app-shell")?.classList.contains("locale-${locale}"), "language ${locale}");
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return true;
  })()`;
}

/** Theme by tone: "charcoal" = Obsidian, "parchment" = Paper. */
const setTone = (tone) => setPreference("appearance.theme", tone === "parchment" ? "paper" : "codex");
const setLocale = (locale) => setPreference("general.locale", locale);
const tone = () => "document.querySelector('.app-shell')?.dataset.workbenchTone";
/** Switches Obsidian <-> Paper, as the theme toggle used to (and as the command center "theme" action does). */
const toggleTone = () => `(() => { const current = document.querySelector('.app-shell')?.dataset.workbenchTone;
  return ${setPreference("appearance.theme", "__THEME__")}; })()`.replace('"__THEME__"', "current === 'parchment' ? 'codex' : 'paper'");
/** Switches 中文 <-> English. */
const toggleLocale = () => `(() => { const current = document.querySelector('.app-shell')?.classList.contains('locale-en') ? 'en' : 'zh';
  return ${setPreference("general.locale", "__LOCALE__")}; })()`.replace('"__LOCALE__"', "current === 'en' ? 'zh' : 'en'");

function openPanel(label) {
  const pattern = label instanceof RegExp ? label.source : String(label).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return `(async () => {
    ${waitFor}
    const re = new RegExp(${quote(pattern)});
    const tab = () => byText(".wb-inspector-tabs [role=tab]", re);
    if (tab()) { tab().click(); return true; }
    const inspector = document.querySelector("#wb-inspector");
    if (!inspector || inspector.hidden) {
      const toggle = [...document.querySelectorAll(".shell-titlebar-actions button[aria-pressed]")].find((node) => node.getAttribute("aria-pressed") === "false");
      toggle?.click();
      await waitFor(() => document.querySelector("#wb-inspector:not([hidden]) .wb-inspector-launcher"), "inspector open");
    }
    if (tab()) { tab().click(); return true; }
    document.querySelector(".wb-inspector-launcher").click();
    await waitFor(() => document.querySelector(".shell-launcher-menu [data-menu-item]"), "launcher open");
    // Six panels are listed; "More panels…" discloses the rest.
    if (!byText(".shell-launcher-menu [role^=menuitem]", re)) document.querySelector('.shell-launcher-menu [data-menu-item="more-panels"]')?.click();
    const entry = await waitFor(() => byText(".shell-launcher-menu [role^=menuitem]", re), "launcher entry " + re);
    entry.click();
    await waitFor(() => tab() || document.querySelector(".cz-page, .customize-page") , "panel " + re);
    return true;
  })()`;
}

const AGENT_TABS = { "Mission Control": "mission", Missions: "mission", "任务指挥舱": "mission", "任务": "mission",
  Workflows: "workflow", "工作流": "workflow", Automations: "automation", "自动化": "automation" };

function openView(label) {
  const tab = AGENT_TABS[label];
  return `(async () => {
    ${waitFor}
    const tab = ${quote(tab ?? null)};
    if (!tab) {
      const button = await waitFor(() => byText(".wb-view-switch button", new RegExp("^" + ${quote(label)} + "$")), "view " + ${quote(label)});
      button.click();
      return true;
    }
    if (!document.querySelector('[data-agents-tab="' + tab + '"]')) {
      const agents = await waitFor(() => document.querySelector('.shell-view[data-view="agents"] button'), "Agents view");
      agents.click();
    }
    const target = await waitFor(() => document.querySelector('[data-agents-tab="' + tab + '"]'), "Agents tab " + tab);
    target.click();
    await waitFor(() => document.querySelector('[data-agents-tab="' + tab + '"][aria-selected="true"]'), "Agents tab selected");
    return true;
  })()`;
}

/** The selected Agents tab id ("mission" | "workflow" | "automation"), or "code" when the conversation shows. */
const currentView = () => `(() => document.querySelector('[data-agents-tab][aria-selected="true"]')?.dataset.agentsTab
  ?? (document.querySelector('.shell-view[data-view="code"] button[aria-pressed="true"]') ? "code" : null))()`;

function sessionMenu(sessionSelector, item) {
  return `(async () => {
    ${waitFor}
    const row = await waitFor(() => document.querySelector(${quote(sessionSelector)}), "session row");
    row.querySelector(".wb-session-more").click();
    const entry = await waitFor(() => document.querySelector('.shell-menu [data-menu-item=${quote(item).slice(1, -1)}]'), "row menu item " + ${quote(item)});
    entry.click();
    return true;
  })()`;
}

/** Switches the sidebar session list between active and archived sessions through its header menu. */
function showArchived(archived) {
  return `(async () => {
    ${waitFor}
    const button = await waitFor(() => document.querySelector(".wb-archive-toggle"), "session list menu");
    if ((button.getAttribute("aria-pressed") === "true") === ${archived ? "true" : "false"}) return true;
    button.click();
    const entry = await waitFor(() => document.querySelector('.shell-menu [data-menu-item="${archived ? "archived" : "active"}"]'), "archived filter");
    entry.click();
    return true;
  })()`;
}

/** Composer "+" menu item (attach, documents, reference, commands, suggestions). Resolves with its aria-checked or true. */
function composerMenu(item, { read = false } = {}) {
  return `(async () => {
    ${waitFor}
    const button = await waitFor(() => document.querySelector(".wb-composer-add:not(:disabled)"), "composer + menu");
    if (button.getAttribute("aria-expanded") !== "true") button.click();
    const item = ${quote(item)};
    const entry = await waitFor(() => document.querySelector('.shell-menu [data-menu-item="' + item + '"]'), "composer menu " + item);
    const checked = entry.getAttribute("aria-checked");
    if (${read ? "true" : "false"}) { button.click(); return checked; }
    entry.click();
    return checked ?? true;
  })()`;
}

/** Opens inspector panes by id (the launcher's entries carry the pane id), in order, into the current group. */
function openPanes(ids) {
  return `(async () => {
    ${waitFor}
    for (const id of ${quote(ids)}) {
      if (document.querySelector('#wb-inspector [data-dock-tab="' + id + '"]')) continue;
      const inspector = document.querySelector("#wb-inspector");
      if (!inspector || inspector.hidden) {
        const toggle = [...document.querySelectorAll(".shell-titlebar-actions button[aria-pressed]")].find((node) => node.getAttribute("aria-pressed") === "false");
        toggle?.click();
        await waitFor(() => document.querySelector("#wb-inspector:not([hidden]) .wb-inspector-launcher"), "inspector open");
      }
      document.querySelector(".wb-inspector-launcher").click();
      await waitFor(() => document.querySelector('.shell-launcher-menu [data-menu-item]'), "launcher open");
      // The launcher lists six panels, then "More panels…" discloses the rest.
      if (!document.querySelector('.shell-launcher-menu [data-menu-item="' + id + '"]')) document.querySelector('.shell-launcher-menu [data-menu-item="more-panels"]')?.click();
      const entry = await waitFor(() => document.querySelector('.shell-launcher-menu [data-menu-item="' + id + '"]'), "launcher entry " + id);
      entry.click();
      await waitFor(() => document.querySelector('#wb-inspector [data-dock-tab="' + id + '"]'), "pane " + id);
    }
    return true;
  })()`;
}

module.exports = { setLanguage, openPanes, composerMenu, setPreference, setTone, setLocale, tone, toggleTone, toggleLocale, openPanel, openView, currentView, sessionMenu, showArchived };
