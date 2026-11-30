import { lazy, Suspense, useCallback, useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { Check, ChevronDown, ChevronRight, ClipboardList, FilePen, Hand, ListChecks, ShieldAlert, Zap } from "lucide-react";
import type { Locale } from "./types";
import type { WorkbenchEffectiveRules, WorkbenchPermissionMode, WorkbenchPermissionStatus } from "./permissionTypes";
import { PERMISSION_MODES, permissionModeCopy } from "./permissionModeCopy.ts";
import { nextMenuIndex } from "./sessionControlsState";
// The effective-rules dialog opens on demand, so it stays out of the first-paint bundle.
const WorkbenchEffectiveRulesDialog = lazy(() => import("./WorkbenchEffectiveRules").then((module) => ({ default: module.WorkbenchEffectiveRulesDialog })));

const ICONS: Record<WorkbenchPermissionMode, (size: number) => ReactNode> = {
  manual: (size) => <Hand size={size} aria-hidden="true" />,
  "accept-edits": (size) => <FilePen size={size} aria-hidden="true" />,
  plan: (size) => <ClipboardList size={size} aria-hidden="true" />,
  auto: (size) => <Zap size={size} aria-hidden="true" />,
  bypass: (size) => <ShieldAlert size={size} aria-hidden="true" />,
};

/**
 * The composer's permission picker: a menu of the modes, each with the one
 * line that says what it allows and what still asks, the folder's default
 * marked, Bypass listed only after the Settings unlock (the main process
 * refuses it otherwise), and a read-only view of the session's effective rules.
 */
export function WorkbenchPermissionPicker({ status, locale, busy, describedBy, onMode, loadRules }: {
  status: WorkbenchPermissionStatus;
  locale: Locale;
  busy: boolean;
  describedBy?: string;
  onMode: (mode: WorkbenchPermissionMode) => void;
  loadRules?: () => Promise<WorkbenchEffectiveRules>;
}) {
  const text = permissionModeCopy[locale];
  const menuId = useId();
  const [open, setOpen] = useState(false);
  const [rulesOpen, setRulesOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const modes = PERMISSION_MODES.filter((mode) => mode !== "bypass" || status.bypassUnlocked || status.mode === "bypass");
  const locked = !status.bypassUnlocked && status.mode !== "bypass";
  const items = () => [...(menu.current?.querySelectorAll<HTMLButtonElement>("[data-menu-item]") ?? [])];

  const close = useCallback((restore = true) => {
    setOpen(false);
    if (restore) trigger.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => { if (busy) setOpen(false); }, [busy]);
  // The checked mode takes focus when the menu opens; a click outside closes it.
  useEffect(() => {
    if (!open) return;
    const current = items().find((item) => item.getAttribute("aria-checked") === "true") ?? items()[0];
    current?.focus({ preventScroll: true });
    const outside = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!menu.current?.contains(target) && !trigger.current?.contains(target)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [open]);

  const onMenuKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.key === "Tab") { setOpen(false); return; }
    const list = items();
    const index = list.indexOf(document.activeElement as HTMLButtonElement);
    const next = nextMenuIndex(index, event.key, list.length);
    if (next !== index && ["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      list[next]?.focus();
    }
  };

  const choose = (mode: WorkbenchPermissionMode) => {
    close();
    if (mode !== status.mode) onMode(mode);
  };

  return (
    <>
      <button ref={trigger} type="button" className="wb-permission-trigger" aria-haspopup="menu" aria-expanded={open}
        aria-controls={open ? menuId : undefined} aria-label={`${text.picker.open}: ${text[status.mode]}`} aria-describedby={describedBy}
        disabled={busy} data-mode={status.mode}
        onClick={() => setOpen((value) => !value)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); setOpen(true); }
        }}>
        {ICONS[status.mode](13)}
        <span>{text[status.mode]}</span>
        <ChevronDown size={12} aria-hidden="true" />
      </button>
      {open ? (
        <div className="wb-permission-popover">
          <div ref={menu} id={menuId} role="menu" aria-label={text.picker.open} className="wb-permission-menu" onKeyDown={onMenuKey}>
            {modes.map((mode) => {
              const isDefault = status.rememberedMode === mode;
              return (
                <button key={mode} type="button" role="menuitemradio" aria-checked={mode === status.mode} data-menu-item data-mode={mode}
                  className="wb-permission-option" onClick={() => choose(mode)}>
                  <span className="wb-permission-option-icon">{ICONS[mode](15)}</span>
                  <span className="wb-permission-option-text">
                    <span className="wb-permission-option-name">
                      {text[mode]}
                      {isDefault ? <span className="wb-permission-default" title={text.picker.defaultHint}>{text.picker.defaultBadge}</span> : null}
                    </span>
                    <span className="wb-permission-option-hint">{text.modeHint[mode]}</span>
                  </span>
                  {mode === status.mode ? <span className="wb-permission-option-check" aria-hidden="true"><Check size={14} strokeWidth={2} /></span> : null}
                </button>
              );
            })}
            {loadRules ? (
              <button type="button" role="menuitem" data-menu-item className="wb-permission-rules-link"
                onClick={() => { setOpen(false); setRulesOpen(true); }}>
                <ListChecks size={14} aria-hidden="true" /><span>{text.picker.viewRules}</span><ChevronRight size={13} aria-hidden="true" />
              </button>
            ) : null}
          </div>
          {locked ? <p className="wb-permission-locked">{text.picker.bypassLocked}</p> : null}
        </div>
      ) : null}
      {rulesOpen && loadRules ? (
        <Suspense fallback={null}><WorkbenchEffectiveRulesDialog locale={locale} load={loadRules}
          onClose={() => { setRulesOpen(false); trigger.current?.focus({ preventScroll: true }); }} /></Suspense>
      ) : null}
    </>
  );
}
