"use strict";

// Page-side helpers for desktop tests that drive the composer's permission picker
// (src/WorkbenchPermissionPicker.tsx). Each function is serialized with
// toString() and runs in the renderer, so it must be self-contained.

/** The picker's state; opens the menu briefly to list the offered modes and the default badge. */
async function pickerState() {
  const control = document.querySelector(".wb-permission-control");
  const trigger = control?.querySelector(".wb-permission-trigger");
  if (!control || !trigger) return null;
  const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
  // Empty while the picker is disabled (a switch or a plan card in progress).
  let options = [];
  let defaults = [];
  if (!trigger.disabled) {
    const wasOpen = trigger.getAttribute("aria-expanded") === "true";
    if (!wasOpen) { trigger.click(); await settle(); }
    const items = [...document.querySelectorAll(".wb-permission-menu [role=menuitemradio]")];
    options = items.map((item) => item.dataset.mode);
    defaults = items.filter((item) => item.querySelector(".wb-permission-default")).map((item) => item.dataset.mode);
    if (!wasOpen) {
      document.querySelector(".wb-permission-menu")?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await settle();
    }
  }
  return { mode: control.dataset.mode, shell: control.dataset.nativeShell, value: trigger.dataset.mode, disabled: trigger.disabled,
    hint: control.querySelector(".wb-permission-hint")?.textContent ?? null, options, defaults,
    banner: document.querySelector(".wb-bypass-banner")?.textContent ?? null };
}

/** Picks `mode` with the mouse: opens the menu and clicks the option. False when the picker or the option is unavailable. */
async function pickMode(mode) {
  const trigger = document.querySelector(".wb-permission-control .wb-permission-trigger");
  if (!trigger || trigger.disabled) return false;
  const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
  if (trigger.getAttribute("aria-expanded") !== "true") { trigger.click(); await settle(); }
  const option = document.querySelector(`.wb-permission-menu [role=menuitemradio][data-mode="${mode}"]`);
  if (!option) {
    document.querySelector(".wb-permission-menu")?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    return false;
  }
  option.click();
  return true;
}

module.exports = { pickerState, pickMode };
