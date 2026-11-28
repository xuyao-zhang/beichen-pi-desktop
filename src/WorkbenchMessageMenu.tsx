import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { Copy, GitFork } from "lucide-react";
import { sessionControlsCopy } from "./sessionControlsCopy";
import { clampMenuPosition, nextMenuIndex } from "./sessionControlsState";
import type { Locale } from "./types";
import "./sessionControls.css";

export interface MessageMenuRequest {
  x: number;
  y: number;
  /** Native Pi entry for the message; absent for messages that are not yet saved. */
  entryId?: string;
  text: string;
  returnFocus?: HTMLElement | null;
}

/** Opens the menu from a context-menu event or from the keyboard (Shift+F10 / ContextMenu key). */
export function messageMenuRequest(event: { clientX: number; clientY: number; currentTarget: HTMLElement; target: EventTarget | null },
  entryId: string | undefined, text: string): MessageMenuRequest {
  const keyboard = event.clientX === 0 && event.clientY === 0;
  const box = event.currentTarget.getBoundingClientRect();
  return {
    x: keyboard ? box.right - 196 : event.clientX,
    y: keyboard ? box.top + 8 : event.clientY,
    entryId, text,
    returnFocus: (event.target instanceof HTMLElement ? event.target.closest<HTMLElement>("button, [tabindex]") : null) ?? event.currentTarget,
  };
}

export function WorkbenchMessageMenu({ request, locale, canFork, onFork, onCopy, onClose }: {
  request: MessageMenuRequest;
  locale: Locale;
  canFork: boolean;
  onFork(entryId: string): void;
  onCopy(text: string): void;
  onClose(): void;
}) {
  const text = sessionControlsCopy(locale);
  const menu = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: request.x, top: request.y });
  const items = [
    ...(request.entryId ? [{ id: "fork", label: text.forkFromHere, icon: <GitFork size={14} aria-hidden="true" />, disabled: !canFork,
      title: canFork ? text.forkFromHere : text.forkBusy, run: () => request.entryId && onFork(request.entryId) }] : []),
    ...(request.text ? [{ id: "copy", label: text.copyMessage, icon: <Copy size={14} aria-hidden="true" />, disabled: false,
      title: text.copyMessage, run: () => onCopy(request.text) }] : []),
  ];

  const close = (restore = true) => {
    onClose();
    if (restore) window.requestAnimationFrame(() => request.returnFocus?.isConnected && request.returnFocus.focus({ preventScroll: true }));
  };

  useLayoutEffect(() => {
    const node = menu.current;
    if (!node) return;
    const box = node.getBoundingClientRect();
    setPosition(clampMenuPosition(request.x, request.y, box.width, box.height, window.innerWidth, window.innerHeight));
    node.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true });
  }, [request]);

  useEffect(() => {
    const dismiss = (event: Event) => {
      if (event.target instanceof Node && menu.current?.contains(event.target)) return;
      onClose();
    };
    const dismissQuietly = () => onClose();
    window.addEventListener("pointerdown", dismiss, true);
    window.addEventListener("wheel", dismissQuietly, { passive: true, capture: true });
    window.addEventListener("resize", dismissQuietly);
    window.addEventListener("blur", dismissQuietly);
    return () => {
      window.removeEventListener("pointerdown", dismiss, true);
      window.removeEventListener("wheel", dismissQuietly, true);
      window.removeEventListener("resize", dismissQuietly);
      window.removeEventListener("blur", dismissQuietly);
    };
  }, [onClose]);

  const keyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const buttons = [...(menu.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.key === "Tab") {
      event.preventDefault();
      close();
      return;
    }
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = nextMenuIndex(current, event.key, buttons.length);
    if (next !== current && next >= 0) {
      event.preventDefault();
      buttons[next]?.focus();
    }
  };

  if (!items.length) return null;
  return <div className="wb-message-menu" role="menu" aria-label={text.messageActions} ref={menu} style={position}
    onKeyDown={keyDown} onContextMenu={(event) => event.preventDefault()}>
    {items.map((item) => <button key={item.id} type="button" role="menuitem" disabled={item.disabled} title={item.title}
      data-message-action={item.id} onClick={() => { close(item.id !== "fork"); item.run(); }}>
      {item.icon}<span>{item.label}</span>
    </button>)}
  </div>;
}
