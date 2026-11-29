"use strict";

/**
 * Remembers where the main window was: size, position and whether it was maximised. A new window
 * opens where the last one closed (later windows cascade by 28 px while another is open). A position
 * that no longer fits any display — a monitor was unplugged or the scaling changed — falls back to a
 * centred window on the primary display.
 */

const DEFAULT_SIZE = { width: 1440, height: 900 };
const MIN_SIZE = { width: 980, height: 660 };
const CASCADE = 28;

function finite(value) {
  return typeof value === "number" && Number.isFinite(value);
}

/** Validates stored state; anything malformed is dropped. */
function parseWindowState(value) {
  if (!value || typeof value !== "object") return null;
  const { x, y, width, height, maximized } = value;
  if (![x, y, width, height].every(finite)) return null;
  if (width < MIN_SIZE.width || height < MIN_SIZE.height || width > 16384 || height > 16384) return null;
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height), maximized: maximized === true };
}

function visibleArea(bounds, workArea) {
  const width = Math.min(bounds.x + bounds.width, workArea.x + workArea.width) - Math.max(bounds.x, workArea.x);
  const height = Math.min(bounds.y + bounds.height, workArea.y + workArea.height) - Math.max(bounds.y, workArea.y);
  return width > 0 && height > 0 ? width * height : 0;
}

/**
 * The bounds for a new window. `displays` are Electron Display objects (only workArea is read),
 * `openWindows` the number of windows already open.
 */
function initialBounds(stored, displays, primaryWorkArea, openWindows = 0) {
  const state = parseWindowState(stored);
  const centred = () => {
    const width = Math.min(DEFAULT_SIZE.width, primaryWorkArea.width);
    const height = Math.min(DEFAULT_SIZE.height, primaryWorkArea.height);
    return { x: Math.round(primaryWorkArea.x + (primaryWorkArea.width - width) / 2),
      y: Math.round(primaryWorkArea.y + (primaryWorkArea.height - height) / 2), width, height, maximized: false };
  };
  if (!state) return centred();
  // At least a third of the window, including its title bar, must land on some display.
  const titleBar = { x: state.x, y: state.y, width: state.width, height: 44 };
  const fits = displays.some((display) => visibleArea(state, display.workArea) >= state.width * state.height / 3
    && visibleArea(titleBar, display.workArea) > 0);
  if (!fits) return centred();
  const offset = openWindows * CASCADE;
  return { ...state, x: state.x + offset, y: state.y + offset, maximized: openWindows === 0 && state.maximized };
}

/** Saves the window's normal (unmaximised) bounds and maximised state, at most every 400 ms while it moves. */
function trackWindowState(win, save, { now = Date.now, backoffMs = 30_000 } = {}) {
  let timer = null;
  let failedAt = -Infinity;
  // Remembering the bounds is a convenience: a locked or read-only settings file must never throw out of a timer or
  // the close handler, and a failing write is not retried on every resize tick (it blocks while it retries).
  const capture = (closing) => {
    if (win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return;
    if (!closing && now() - failedAt < backoffMs) return;
    try {
      save({ ...win.getNormalBounds(), maximized: win.isMaximized() });
      failedAt = -Infinity;
    } catch {
      failedAt = now();
    }
  };
  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { timer = null; capture(false); }, 400);
  };
  for (const event of ["resize", "move", "maximize", "unmaximize"]) win.on(event, schedule);
  win.on("close", () => { if (timer) clearTimeout(timer); capture(true); });
}

module.exports = { DEFAULT_SIZE, MIN_SIZE, initialBounds, parseWindowState, trackWindowState };
