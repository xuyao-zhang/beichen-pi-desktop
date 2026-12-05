import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { Check } from "lucide-react";
import { Keycaps } from "../design/Keycaps.tsx";
import type { ShellMenuItem } from "./ShellMenu";

/** The open menu (loaded on first use, off the entry bundle). See ShellMenu.tsx for the contract. */
export function ShellMenuList({ items, label, onClose, className = "", autoFocus = true, header }: {
  items: ShellMenuItem[];
  label: string;
  onClose: (refocus: boolean) => void;
  className?: string;
  autoFocus?: boolean;
  header?: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const typed = useRef({ text: "", at: 0 });
  const close = useRef(onClose);
  close.current = onClose;
  useLayoutEffect(() => {
    if (!autoFocus) return;
    const current = ref.current?.querySelector<HTMLButtonElement>("[role=menuitemradio][aria-checked=true]:not(:disabled)");
    const first = current ?? ref.current?.querySelector<HTMLButtonElement>("[role^=menuitem]:not(:disabled)");
    first?.focus({ preventScroll: true });
    if (current) current.scrollIntoView?.({ block: "nearest" });
  }, [autoFocus]);
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      const host = ref.current?.closest(".shell-menu-host") ?? ref.current;
      if (host && !host.contains(event.target as Node)) close.current(false);
    };
    const dismiss = () => close.current(false);
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("blur", dismiss);
    window.addEventListener("beichen:open-inspector-tab", dismiss);
    window.addEventListener("beichen:wave4-command", dismiss);
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("blur", dismiss);
      window.removeEventListener("beichen:open-inspector-tab", dismiss);
      window.removeEventListener("beichen:wave4-command", dismiss);
    };
  }, []);
  return <div ref={ref} role="menu" aria-label={label} className={`wb-menu shell-menu ${className}`} data-workbench-overlay=""
    onKeyDown={(event) => {
      if (event.nativeEvent.isComposing) return;
      const target = event.target as HTMLElement;
      if (target instanceof HTMLInputElement && !["ArrowDown", "ArrowUp", "Escape", "Tab"].includes(event.key)) return;
      const entries = [...(ref.current?.querySelectorAll<HTMLButtonElement>("[role^=menuitem]:not(:disabled)") ?? [])];
      const index = entries.indexOf(document.activeElement as HTMLButtonElement);
      const move = (next: number) => { event.preventDefault(); entries[(next + entries.length) % entries.length]?.focus(); };
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close.current(true); }
      else if (event.key === "Tab") close.current(false);
      else if (event.key === "ArrowDown") move(index + 1);
      else if (event.key === "ArrowUp") move(index < 0 ? entries.length - 1 : index - 1);
      else if (event.key === "Home") move(0);
      else if (event.key === "End") move(entries.length - 1);
      else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey && !(target instanceof HTMLInputElement)) {
        const now = performance.now();
        typed.current = { text: (now - typed.current.at > 700 ? "" : typed.current.text) + event.key.toLocaleLowerCase(), at: now };
        const start = Math.max(0, index);
        const ordered = [...entries.slice(start + (typed.current.text.length === 1 ? 1 : 0)), ...entries.slice(0, start + 1)];
        const hit = ordered.find((entry) => (entry.dataset.label ?? "").toLocaleLowerCase().startsWith(typed.current.text));
        if (hit) { event.preventDefault(); hit.focus(); }
      }
    }}>
    {header}
    {items.map((item) => <MenuEntry key={item.id} item={item} onChosen={(keyboard) => close.current(keyboard)} />)}
  </div>;
}

function MenuEntry({ item, onChosen }: { item: ShellMenuItem; onChosen: (keyboard: boolean) => void }) {
  const role = item.checked === undefined ? "menuitem" : item.radio ? "menuitemradio" : "menuitemcheckbox";
  return <>
    {item.separatorBefore ? <hr className="wb-menu-separator shell-menu-separator" /> : null}
    {item.heading ? <p className="wb-menu-heading shell-menu-heading" role="presentation">{item.heading}</p> : null}
    <button type="button" role={role} className={`wb-menu-item shell-menu-item${item.danger ? " is-danger" : ""}`} data-menu-item={item.id}
      data-label={item.label} aria-checked={item.checked === undefined ? undefined : item.checked} disabled={item.disabled}
      aria-expanded={item.expanded} tabIndex={-1} onClick={(event) => { if (!item.keepOpen) onChosen(event.detail === 0); item.onSelect(); }}>
      <span className="wb-menu-icon shell-menu-icon" aria-hidden="true">{item.checked && !(item.icon && !item.radio) ? <Check size={14} /> : item.icon}</span>
      <span className="wb-menu-label shell-menu-label">{item.label}{item.detail ? <small>{item.detail}</small> : null}</span>
      {item.shortcut ? <Keycaps chord={item.shortcut} /> : null}
      {item.checked !== undefined && item.icon && !item.radio ? <span className="wb-menu-check" data-on={item.checked ? "true" : "false"} aria-hidden="true">{item.checked ? <Check size={12} strokeWidth={2} /> : null}</span> : null}
    </button>
  </>;
}

