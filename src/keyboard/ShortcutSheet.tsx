import { Fragment, useEffect, useId, useMemo, useRef, useState } from "react";
import { Keyboard, X } from "lucide-react";
import type { Locale } from "../types.ts";
import { WorkbenchDialog, WorkbenchIconButton } from "../WorkbenchControls";
import { matchesWorkbenchQuery } from "../workbenchState";
import { keyboardCopy } from "./keyboardCopy.ts";
import { compactKeys } from "./compactKeys.ts";
import { groupLabel, SHORTCUT_GROUPS, shortcutRows } from "./keymapTools.ts";
import { useEffectiveShortcuts } from "./useEffectiveShortcuts.ts";
import { usePreference } from "../settings/usePreferences.ts";
import "./keyboard.css";
import { Keycaps } from "../design/Keycaps.tsx";
import { KeyHints } from "../design/KeyHints.tsx";

/**
 * The Ctrl+/ cheat sheet. Every row comes from the keymap the window handler dispatches
 * (src/keyboard/workbenchKeymap.ts) with the person's remapped chords and send key, so it lists exactly the keys that work,
 * on this platform.
 */
export function ShortcutSheet({ locale, mac, close }: { locale: Locale; mac: boolean; close: () => void }) {
  const text = keyboardCopy(locale);
  const [query, setQuery] = useState("");
  const headingId = useId();
  const filter = useRef<HTMLInputElement>(null);
  // After the dialog opens (showModal focuses its first control, the close button), the filter takes focus.
  useEffect(() => filter.current?.focus({ preventScroll: true }), []);
  const bindings = useEffectiveShortcuts();
  const [sendKey] = usePreference("general.sendKey");
  const rows = useMemo(() => shortcutRows(locale, mac, { bindings, sendKey }), [bindings, locale, mac, sendKey]);
  const shown = rows.filter((row) => matchesWorkbenchQuery(query, row.label, row.when ?? "",
    row.keys.map((sequence) => sequence.map((chord) => chord.join("+")).join(" ")).join(" ")));
  return (
    <WorkbenchDialog label={text.title} close={close} className="wb-shortcut-sheet">
      <header className="wb-shortcut-head">
        <Keyboard size={17} aria-hidden="true" />
        <h2 id={headingId}>{text.title}</h2>
        <WorkbenchIconButton label={text.close} onClick={close}><X size={17} /></WorkbenchIconButton>
      </header>
      <input ref={filter} className="wb-shortcut-filter" type="text" role="searchbox" aria-label={text.filter} placeholder={text.filter}
        value={query} onChange={(event) => setQuery(event.currentTarget.value)} />
      <div className="wb-shortcut-groups" aria-labelledby={headingId}>
        {SHORTCUT_GROUPS.map((group) => {
          const items = shown.filter((row) => row.group === group);
          if (!items.length) return null;
          return (
            <section key={group} className="wb-shortcut-group" aria-label={groupLabel(group, locale)}>
              <h3>{groupLabel(group, locale)}</h3>
              <dl>
                {items.map((row) => (
                  <div key={row.id} className="wb-shortcut-row" data-shortcut={row.id}>
                    <dt>{row.label}{row.when ? <small>{row.when}</small> : null}</dt>
                    <dd>
                      {compactKeys(row.keys).map((sequence, alternative) => (
                        <Fragment key={alternative}>
                          {alternative ? <span className="wb-shortcut-or">{text.or}</span> : null}
                          {sequence.map((chord, step) => (
                            <Fragment key={step}>
                              {step ? <span className="wb-shortcut-then" aria-label={text.then}> </span> : null}
                              <Keycaps keys={chord} />
                            </Fragment>
                          ))}
                        </Fragment>
                      ))}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          );
        })}
        {shown.length ? null : <p className="wb-empty" role="status">{text.noMatches}</p>}
      </div>
      <footer className="wb-shortcut-foot" aria-hidden="true">
        <KeyHints text={locale === "zh" ? "Esc 关闭" : "Esc Close"} />
      </footer>
    </WorkbenchDialog>
  );
}
