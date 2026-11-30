"use strict";

// Page-side audit of an inspector tab strip (round 9a). Serialized with String(fn) and run in the renderer, so it is
// self-contained. The rule: a strip never shows a partly visible tab. Every tab is either whole inside the strip, or it
// is hidden and listed in the "More tabs" menu behind the button at the strip's end; the current tab is always whole.

/**
 * Returns what a reviewer would see wrong with the strip in `rootSelector`'s first tab rail (null when there is none).
 *   cut        - shown tabs (not hidden into the menu) that leave the strip, or whose label is cut off;
 *   hiddenButShown - tabs marked as waiting in the menu that still paint;
 *   currentWhole   - the selected tab is shown and whole;
 *   button         - null when no tab waits; otherwise the button's accessible name and whether it sits at the strip's end;
 *   waiting        - the tabs waiting in the menu;
 *   underActions   - the strip runs under the cluster of buttons that follows it.
 */
function tabStripAudit(rootSelector) {
  const root = document.querySelector(rootSelector);
  const rail = root && root.querySelector(".wb-dock-tabs");
  if (!rail) return null;
  const box = rail.getBoundingClientRect();
  const tabs = [...rail.children].filter((node) => node.classList.contains("wb-dock-tab"));
  const waiting = tabs.filter((tab) => tab.hasAttribute("data-overflow"));
  const shown = tabs.filter((tab) => !tab.hasAttribute("data-overflow"));
  const name = (tab) => tab.querySelector("[role=tab]").textContent.trim();
  const cut = shown.filter((tab) => {
    const r = tab.getBoundingClientRect();
    const label = tab.querySelector("[role=tab]");
    return r.left < box.left - 1 || r.right > box.right + 1 || label.scrollWidth > label.clientWidth + 1;
  }).map(name);
  const current = rail.querySelector("[role=tab][aria-selected=true]");
  const button = rail.parentElement.querySelector(".wb-dock-overflow");
  const actions = rail.parentElement.querySelector(".wb-dock-actions");
  const last = shown.at(-1)?.getBoundingClientRect();
  const buttonBox = button?.getBoundingClientRect();
  return {
    width: Math.round(box.width), tabs: tabs.length, shown: shown.map(name), waiting: waiting.map(name), cut,
    hiddenButShown: waiting.filter((tab) => getComputedStyle(tab).visibility !== "hidden").map(name),
    currentWhole: Boolean(current) && !current.closest("[data-overflow]") && !cut.includes(current.textContent.trim()),
    button: button ? { label: button.getAttribute("aria-label"), atEnd: Boolean(buttonBox && buttonBox.left >= box.right - 1 && (!actions || buttonBox.right <= actions.getBoundingClientRect().left + 1)) } : null,
    underActions: Boolean(last && actions && last.right > actions.getBoundingClientRect().left + .5),
  };
}

/** Throws a readable message when the audit finds a half-cut tab or a missing or misnamed button. */
function assertTabStrip(assert, audit, locale, context) {
  const say = (what) => `${context}: ${what} ${JSON.stringify(audit)}`;
  assert(audit, say("a tab strip exists"));
  assert.deepEqual(audit.cut, [], say("no tab is clipped"));
  assert.deepEqual(audit.hiddenButShown, [], say("tabs waiting in the menu are not painted"));
  assert.equal(audit.currentWhole, true, say("the current tab is whole"));
  assert.equal(audit.underActions, false, say("the strip does not run under the buttons"));
  if (audit.waiting.length) {
    assert(audit.button, say("tabs that do not fit are behind a More tabs button"));
    assert.equal(audit.button.label, locale === "zh" ? "更多标签页" : "More tabs", say("the button is named in the language of the UI"));
    assert.equal(audit.button.atEnd, true, say("the button sits at the end of the strip"));
  } else assert.equal(audit.button, null, say("no button when every tab fits"));
}

module.exports = { tabStripAudit, assertTabStrip };
