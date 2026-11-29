import { Fragment, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Lock, RotateCcw, X } from "lucide-react";
import type { Locale } from "../../types.ts";
import { chordKeys, type Chord, type ShortcutBinding } from "../../keyboard/workbenchKeymap.ts";
import { compactKeys, type KeyAlternatives } from "../../keyboard/compactKeys.ts";
import { chordFromEvent, conflictsFor, formatChord, REFERENCE_SHORTCUTS, reservedChord, SHORTCUT_COPY } from "../../keyboard/keymapTools.ts";
import { useRowIds } from "./SettingRow.tsx";

const COPY = {
  zh: {
    unbound: "未设置", record: "点按录制新的组合键", recording: "按下新组合键…", hint: "Esc 取消",
    reset: "恢复默认", remove: "移除快捷键", save: "保存", replace: "替换", cancel: "取消", fixed: "这个快捷键不能修改",
    usedBy: (names: string) => `与“${names}”冲突`,
    cannotTake: (names: string) => `“${names}”需要这个按键，换一个组合键。`,
    reserved: { protected: "Esc、Enter、F6、复制粘贴撤销全选和 Alt+F4 受保护，不能占用。", plain: "请加上 Ctrl 或 Alt（功能键除外），否则会影响打字。" },
    conflict: (names: string) => `与“${names}”冲突，请修改其中一个。`,
    joiner: "”、“",
  },
  en: {
    unbound: "Not set", record: "Click to record a new key combination", recording: "Press new keys…", hint: "Esc to cancel",
    reset: "Reset to default", remove: "Remove shortcut", save: "Save", replace: "Replace", cancel: "Cancel", fixed: "This shortcut cannot be changed",
    usedBy: (names: string) => `Conflicts with “${names}”`,
    cannotTake: (names: string) => `“${names}” needs this key. Choose another combination.`,
    reserved: { protected: "Esc, Enter, F6, copy, paste, undo, select all and Alt+F4 are protected.", plain: "Add Ctrl or Alt (except for function keys) so typing still works." },
    conflict: (names: string) => `Conflicts with “${names}”. Change one of them.`,
    joiner: "”, “",
  },
} as const;

export function shortcutName(id: string, locale: Locale) {
  return SHORTCUT_COPY[id as keyof typeof SHORTCUT_COPY]?.label[locale]
    ?? REFERENCE_SHORTCUTS.find((reference) => reference.id === id)?.label[locale] ?? id;
}

export function Keycaps({ chord, mac }: { chord: Chord; mac: boolean }) {
  return <span className="wb-keycaps">{chordKeys(chord, mac).map((cap, index) => <kbd key={index}>{cap}</kbd>)}</span>;
}

/** A shortcut's keys, each alternative once (identical captions collapse, digit runs become a range), as one keycap column. */
export function KeycapList({ alternatives }: { alternatives: KeyAlternatives }) {
  return <>{compactKeys(alternatives).map((sequence, index) => (
    <Fragment key={index}>
      {index ? <span className="wb-shortcut-or" aria-hidden="true">/</span> : null}
      <span className="wb-keycap-sequence">
        {sequence.map((chord, step) => <span key={step} className="wb-keycaps">{chord.map((cap, position) => <kbd key={position}>{cap}</kbd>)}</span>)}
      </span>
    </Fragment>
  ))}</>;
}

/** The trailing slot every shortcut row keeps, so the keycaps of locked rows line up with the others. */
export function ShortcutLock({ label }: { label: string }) {
  return <span className="wb-shortcut-lock" title={label}><Lock size={12} strokeWidth={1.75} aria-label={label} /></span>;
}

interface Captured { chord: Chord; ids: string[]; references: string[] }

/**
 * A shortcut's keys. Click (or Enter/Space) to record: the next chord is captured, then Save (or Replace, when
 * another shortcut uses it) or Cancel. Protected keys and plain keys are refused while recording; Esc cancels the
 * recording without closing Settings. A key a focused control needs (Tab in lists, Enter) can never be taken.
 */
export function ShortcutRecorder({ id, bindings, overridden, fixed, mac, locale, conflictWith, onSet, onReset }: {
  id: string;
  bindings: readonly ShortcutBinding[];
  overridden: boolean;
  fixed: boolean;
  mac: boolean;
  locale: Locale;
  /** Shortcuts this one clashes with right now (from findShortcutConflicts). */
  conflictWith: readonly string[];
  /** `chord` null unbinds; `unbind` lists shortcuts that give the chord up. */
  onSet: (chord: Chord | null, unbind?: readonly string[]) => void;
  onReset: () => void;
}) {
  const text = COPY[locale];
  const { labelId } = useRowIds();
  const binding = bindings.find((item) => item.id === id);
  const [recording, setRecording] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [captured, setCaptured] = useState<Captured>();
  const button = useRef<HTMLButtonElement>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (recording) button.current?.focus(); }, [recording]);
  useEffect(() => { if (captured) saveButton.current?.focus(); }, [captured]);
  const names = (ids: readonly string[]) => ids.map((other) => shortcutName(other, locale)).join(text.joiner);

  const cancel = () => { setRecording(false); setProblem(undefined); setCaptured(undefined); button.current?.focus(); };
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!recording) return;
    // While listening every key belongs to the recorder: nothing reaches Settings or the window.
    event.preventDefault();
    event.stopPropagation();
    if (event.nativeEvent.isComposing || event.key === "Process" || event.repeat) return;
    if (event.key === "Escape" && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) { cancel(); return; }
    const chord = chordFromEvent(event);
    if (!chord) return;
    const reserved = reservedChord(chord);
    if (reserved) { setProblem(text.reserved[reserved]); return; }
    setProblem(undefined);
    setRecording(false);
    setCaptured({ chord, ...conflictsFor(id, chord, bindings) });
  };
  const save = () => {
    if (!captured) return;
    onSet(captured.chord, captured.ids);
    setCaptured(undefined);
    button.current?.focus();
  };

  const chords = binding?.chords ?? [];
  const name = shortcutName(id, locale);
  return (
    <div className="wb-shortcut-recorder" data-shortcut={id} data-overridden={overridden ? "true" : undefined}
      onKeyDown={(event) => { if (captured && event.key === "Escape") { event.preventDefault(); event.stopPropagation(); cancel(); } }}>
      <div className="wb-shortcut-recorder-main">
        {overridden ? <span className="wb-shortcut-dot" aria-hidden="true" /> : null}
        {fixed ? (
          <span className="wb-shortcut-chord is-fixed" title={text.fixed} aria-labelledby={labelId}>
            <KeycapList alternatives={chords.map((chord) => [chordKeys(chord, mac)])} />
          </span>
        ) : (
          <button ref={button} type="button" className={`wb-shortcut-chord${recording ? " is-recording" : ""}`} aria-labelledby={labelId}
            aria-pressed={recording} title={recording ? text.hint : text.record}
            onClick={() => { setCaptured(undefined); setProblem(undefined); setRecording((value) => !value); }}
            onKeyDown={onKeyDown} onBlur={() => { if (recording) { setRecording(false); setProblem(undefined); } }}>
            {recording ? <span className="wb-shortcut-listening">{text.recording}</span>
              : captured ? <Keycaps chord={captured.chord} mac={mac} />
              : chords.length ? <KeycapList alternatives={chords.map((chord) => [chordKeys(chord, mac)])} />
              : <span className="wb-shortcut-unbound">{text.unbound}</span>}
          </button>
        )}
        <span className="wb-shortcut-tail">
          {fixed ? <ShortcutLock label={text.fixed} /> : null}
          {!fixed && chords.length && !recording && !captured ? <button type="button" className="wb-icon-button is-remove" aria-label={`${text.remove} · ${name}`}
            title={text.remove} onClick={() => onSet(null)}><X size={14} strokeWidth={1.75} aria-hidden="true" /></button> : null}
          {overridden && !recording && !captured ? <button type="button" className="wb-icon-button" aria-label={`${text.reset} · ${name}`}
            title={text.reset} onClick={onReset}><RotateCcw size={14} strokeWidth={1.75} aria-hidden="true" /></button> : null}
        </span>
      </div>
      {problem ? <p className="wb-setting-error" role="alert">{problem}</p> : null}
      {captured ? (
        <div className="wb-shortcut-capture" role="group" aria-label={formatChord(captured.chord)}>
          {captured.references.length ? <p className="wb-setting-error" role="alert">{text.cannotTake(names(captured.references))}</p>
            : captured.ids.length ? <p className="wb-setting-error" role="alert">{text.usedBy(names(captured.ids))}</p> : null}
          <div className="wb-shortcut-capture-actions">
            {captured.references.length ? null : <button ref={saveButton} type="button" className="wb-button is-ghost" onClick={save}>
              {captured.ids.length ? text.replace : text.save}</button>}
            <button type="button" className="wb-button is-ghost" onClick={cancel}>{text.cancel}</button>
          </div>
        </div>
      ) : conflictWith.length ? <p className="wb-setting-error" role="status">{text.conflict(names(conflictWith))}</p> : null}
    </div>
  );
}
