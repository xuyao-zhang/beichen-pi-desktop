import { lazy, Suspense, useId, useRef, useState, type ReactNode } from "react";

const loadList = () => import("./ShellMenuList");
const ShellMenuList = lazy(() => loadList().then((module) => ({ default: module.ShellMenuList })));
// Warm the menu chunk once the window is idle, so the first open is instant.
if (typeof window !== "undefined") window.setTimeout(() => { void loadList().catch(() => undefined); }, 1200);

/**
 * One menu for the whole shell (spec §4.8): radius 8, e2, 4 px padding, density-scaled rows, a 16 px icon
 * slot and the shortcut right-aligned in meta. Keyboard: arrows, Home/End, type-ahead, Esc returns focus
 * to the button, Tab closes. Items are built when the menu opens, so callers can pass live state.
 */
export interface ShellMenuItem {
  id: string;
  label: string;
  icon?: ReactNode;
  shortcut?: string;
  detail?: string;
  /** Renders a check mark slot and role="menuitemcheckbox"/"menuitemradio". */
  checked?: boolean;
  radio?: boolean;
  disabled?: boolean;
  danger?: boolean;
  /** A group heading shown above this item. */
  heading?: string;
  separatorBefore?: boolean;
  /** Leave the menu open after choosing (a disclosure row such as "More panels"); reports aria-expanded when set to a boolean. */
  keepOpen?: boolean;
  expanded?: boolean;
  onSelect: () => void;
}

/** A button that opens a ShellMenuList anchored to it. */
export function ShellMenuButton({ label, valueLabel, title, className = "", children, items, align = "start", side = "below", menuClassName,
  disabled, onOpenChange, buttonProps, header }: {
  label: string;
  /** A select passes its current value; it is announced after the name (aria-description). */
  valueLabel?: string;
  title?: string;
  className?: string;
  children: ReactNode;
  items: () => ShellMenuItem[];
  align?: "start" | "end";
  side?: "below" | "above";
  menuClassName?: string;
  disabled?: boolean;
  onOpenChange?: (open: boolean) => void;
  buttonProps?: Record<string, string | undefined>;
  header?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();
  const toggle = (next: boolean) => { setOpen(next); onOpenChange?.(next); };
  return <span className="shell-menu-host" data-align={align} data-side={side}>
    <button ref={button} type="button" className={className} aria-label={label} aria-description={valueLabel} title={title ?? label} aria-haspopup="menu"
      aria-expanded={open} aria-controls={open ? id : undefined} disabled={disabled} {...buttonProps}
      onClick={(event) => {
        const next = !open;
        toggle(next);
        if (!next && event.detail > 0) event.currentTarget.blur();
      }}
      onKeyDown={(event) => { if ((event.key === "ArrowDown" || event.key === "ArrowUp") && !open) { event.preventDefault(); toggle(true); } }}>
      {children}
    </button>
    {open ? <div id={id} className="shell-menu-anchor"><Suspense fallback={null}>
      <ShellMenuList items={items()} label={label} className={menuClassName} header={header}
        onClose={(refocus) => { toggle(false); if (refocus) button.current?.focus({ preventScroll: true }); }} />
    </Suspense></div> : null}
  </span>;
}
