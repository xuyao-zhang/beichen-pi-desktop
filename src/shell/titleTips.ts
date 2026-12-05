// Hover hints that replace the browser's native `title` tooltip.
//
// Chromium shows a native tooltip as its own top-level, unowned window, and it keeps that window while the pointer rests
// on the control. For anything that closes an app politely (Process.CloseMainWindow, an installer, a shutdown hook) that
// tooltip is then the process's "main window", so the first close request landed on it and was ignored (round-9 smoke:
// star double-click, Ctrl+F, Esc, close; 4 of 12 runs here, 0 of 12 when the page had no titles). Taking the title away
// when the pointer arrives is too late: the browser already has the text. So a title never stays in the DOM. Every
// `title` that is set (React's setAttribute, `el.title = x`, markup) is kept as `data-wb-tip`, an icon-only control gets
// the text as its accessible name, and one hint drawn in the page takes the native tooltip's place.
//
// `getAttribute("title")`, `hasAttribute("title")` and `el.title` still answer with the text, so code and tests that read
// the title keep working; only `[title]` selectors need `[data-wb-tip]`.

const TIP = "data-wb-tip";
const STAND_IN = "data-wb-tip-label";
const SHOW_DELAY_MS = 500;
const GAP = 8;
const MARGIN = 8;

const isTitle = (name: unknown) => typeof name === "string" && name.length === 5 && name.toLowerCase() === "title";
const isAriaLabel = (name: unknown) => typeof name === "string" && name.length === 10 && name.toLowerCase() === "aria-label";

export function installTitleTips(doc: Document = document): () => void {
  const win = doc.defaultView ?? window;
  const proto = win.Element.prototype;
  const htmlProto = win.HTMLElement.prototype;
  const original = {
    set: proto.setAttribute, remove: proto.removeAttribute, get: proto.getAttribute, has: proto.hasAttribute,
    title: Object.getOwnPropertyDescriptor(htmlProto, "title"),
  };

  const forget = (el: Element) => {
    original.remove.call(el, TIP);
    if (original.has.call(el, STAND_IN)) {
      const standInText = original.get.call(el, STAND_IN);
      original.remove.call(el, STAND_IN);
      // Only clear aria-label when it is still the stand-in we added; never wipe an app-set aria-label.
      if (original.get.call(el, "aria-label") === standInText) original.remove.call(el, "aria-label");
    }
  };
  const adopt = (el: Element, value: string) => {
    const text = value.trim();
    forget(el);
    if (!text) return;
    original.set.call(el, TIP, text);
    const named = original.has.call(el, "aria-label") || original.has.call(el, "aria-labelledby") || Boolean(el.textContent?.trim());
    if (!named) { original.set.call(el, "aria-label", text); original.set.call(el, STAND_IN, text); }
  };
  // A title written through markup or a parser: take it over, wherever it appears.
  const sweep = (root: Element) => {
    for (const el of [root, ...root.querySelectorAll("[title]")]) {
      if (el instanceof win.HTMLElement && original.has.call(el, "title")) {
        const value = original.get.call(el, "title") ?? "";
        original.remove.call(el, "title");
        adopt(el, value);
      }
    }
  };

  proto.setAttribute = function setAttribute(this: Element, name: string, value: string) {
    if (isTitle(name) && this instanceof win.HTMLElement) { adopt(this, String(value)); return; }
    if (isAriaLabel(name)) original.remove.call(this, STAND_IN);
    original.set.call(this, name, value);
  };
  proto.removeAttribute = function removeAttribute(this: Element, name: string) {
    if (isTitle(name)) forget(this);
    else if (isAriaLabel(name)) original.remove.call(this, STAND_IN);
    original.remove.call(this, name);
  };
  proto.getAttribute = function getAttribute(this: Element, name: string) {
    return isTitle(name) && this instanceof win.HTMLElement ? original.get.call(this, TIP) : original.get.call(this, name);
  };
  proto.hasAttribute = function hasAttribute(this: Element, name: string) {
    return isTitle(name) && this instanceof win.HTMLElement ? original.has.call(this, TIP) : original.has.call(this, name);
  };
  if (original.title?.configurable) {
    Object.defineProperty(htmlProto, "title", {
      configurable: true, enumerable: original.title.enumerable,
      get(this: HTMLElement) { return original.get.call(this, TIP) ?? ""; },
      set(this: HTMLElement, value: string) { adopt(this, String(value)); },
    });
  }

  const MODAL_SELECTOR = 'dialog[open], [role="dialog"], .wb-modal[open], .pl-scrim, .wb-rules-backdrop, .wb-first-run-layer';
  const isBlockedByModal = (target: HTMLElement | null): boolean => {
    if (!target) return false;
    const modals = doc.querySelectorAll<HTMLElement>(MODAL_SELECTOR);
    if (!modals.length) return false;
    for (let i = modals.length - 1; i >= 0; i -= 1) {
      const modal = modals[i];
      if (modal.offsetParent === null && getComputedStyle(modal).position !== "fixed") continue;
      return !modal.contains(target);
    }
    return false;
  };

  let anchor: HTMLElement | null = null;
  let bubble: HTMLElement | null = null;
  let timer: number | undefined;
  const hide = () => {
    win.clearTimeout(timer);
    timer = undefined;
    bubble?.remove();
    bubble = null;
  };

  const observer = new win.MutationObserver((records) => {
    let sawModal = false;
    for (const record of records) {
      if (record.type === "attributes" && record.target instanceof win.Element) {
        if (record.attributeName === "title") sweep(record.target);
        if (record.attributeName === "open") sawModal = true;
      }
      for (const node of record.addedNodes) {
        if (node instanceof win.Element) {
          sweep(node);
          if (node.matches?.(MODAL_SELECTOR) || node.querySelector?.(MODAL_SELECTOR)) sawModal = true;
        }
      }
    }
    if (sawModal) { hide(); anchor = null; }
  });
  observer.observe(doc.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ["title", "open"] });
  sweep(doc.documentElement);

  // The hint: one bubble under (or over) the control, after a short rest, closed by a press, key, scroll, resize, modal or leaving.
  const show = () => {
    timer = undefined;
    const text = anchor?.isConnected ? original.get.call(anchor, TIP) : null;
    if (!anchor || !text || isBlockedByModal(anchor)) return;
    const rect = anchor.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    bubble = doc.createElement("div");
    bubble.className = "wb-title-tip";
    original.set.call(bubble, "aria-hidden", "true");
    bubble.textContent = text;
    // The design tokens (and the theme) live on the shell root, so the hint goes inside it.
    (anchor.closest(".app-shell") ?? doc.body).append(bubble);
    const size = bubble.getBoundingClientRect();
    const left = Math.min(Math.max(MARGIN, rect.left + rect.width / 2 - size.width / 2), Math.max(MARGIN, win.innerWidth - MARGIN - size.width));
    const below = rect.bottom + GAP + size.height <= win.innerHeight - MARGIN;
    bubble.style.left = `${Math.round(left)}px`;
    bubble.style.top = `${Math.round(below ? rect.bottom + GAP : Math.max(MARGIN, rect.top - GAP - size.height))}px`;
  };
  const findAnchor = (event: Event): HTMLElement | null => {
    const target = event.target instanceof win.Element ? event.target : null;
    const direct = target?.closest<HTMLElement>(`[${TIP}]`) ?? null;
    if (direct) return direct;
    if (event instanceof win.MouseEvent) {
      const { clientX: x, clientY: y } = event;
      // Disabled controls in Chromium suppress pointerover/pointerout; inspect hit elements and disabled descendants.
      if (typeof doc.elementsFromPoint === "function") {
        for (const el of doc.elementsFromPoint(x, y)) {
          const hit = el.closest<HTMLElement>(`[${TIP}]`);
          if (hit) return hit;
        }
      }
      if (target && target !== doc.documentElement && target !== doc.body) {
        for (const disabled of target.querySelectorAll<HTMLElement>(`:disabled[${TIP}]`)) {
          const rect = disabled.getBoundingClientRect();
          if (rect.width > 0 && rect.height > 0 && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) return disabled;
        }
      }
    }
    return null;
  };
  const enter = (event: Event) => {
    const next = findAnchor(event);
    if (next && isBlockedByModal(next)) {
      hide();
      anchor = null;
      return;
    }
    if (next === anchor) return;
    hide();
    anchor = next;
    if (anchor) timer = win.setTimeout(show, SHOW_DELAY_MS);
  };
  const leave = (event: Event) => {
    const to = (event as PointerEvent).relatedTarget;
    if (anchor && to instanceof win.Node && anchor.contains(to)) return;
    hide();
    anchor = null;
  };
  const dismiss = () => { hide(); anchor = null; };
  const events: Array<[string, EventListener]> = [
    ["pointerover", enter], ["pointermove", enter], ["pointerout", leave], ["pointerdown", dismiss], ["mousedown", dismiss],
    ["click", dismiss], ["keydown", dismiss], ["wheel", dismiss], ["contextmenu", dismiss], ["dragstart", dismiss],
    ["scroll", dismiss], ["visibilitychange", dismiss],
  ];
  for (const [name, handler] of events) doc.addEventListener(name, handler, { capture: true, passive: true });
  win.addEventListener("blur", dismiss);
  win.addEventListener("resize", dismiss);
  win.addEventListener("beichen:wave4-command", dismiss);

  return () => {
    observer.disconnect();
    hide();
    for (const [name, handler] of events) doc.removeEventListener(name, handler, { capture: true });
    win.removeEventListener("blur", dismiss);
    win.removeEventListener("resize", dismiss);
    win.removeEventListener("beichen:wave4-command", dismiss);
    proto.setAttribute = original.set;
    proto.removeAttribute = original.remove;
    proto.getAttribute = original.get;
    proto.hasAttribute = original.has;
    if (original.title) Object.defineProperty(htmlProto, "title", original.title);
  };
}

// Importing the module is what turns the hints on (main.tsx imports it after the first paint).
if (typeof document !== "undefined") installTitleTips();
