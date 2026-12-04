import { useMemo, useState } from "react";
import { RotateCcw, Search } from "lucide-react";
import { chordKeys, type Chord } from "../../keyboard/workbenchKeymap.ts";
import { isFixedShortcut, SHORTCUT_SEARCH_SYNONYMS, unifyZhGlossary, WORKBENCH_SHORTCUTS } from "../../keyboard/keymapTable.ts";
import {
  composerKeyReferences, findShortcutConflicts, formatChord, groupLabel, REFERENCE_SHORTCUTS, SHORTCUT_GROUPS, shortcutLabel, shortcutWhen,
} from "../../keyboard/keymapTools.ts";
import { useEffectiveShortcuts } from "../../keyboard/useEffectiveShortcuts.ts";
import { matchesWorkbenchQuery } from "../../workbenchState";
import { getPreferences, setPreference, usePreference } from "../usePreferences.ts";
import type { StoredChord } from "../preferences.ts";
import { KeycapList, SettingRow, SettingSection, ShortcutLock, ShortcutRecorder } from "../controls/index.ts";
import type { SettingsPageProps } from "../pageTypes.ts";

const toStored = (chord: Chord): StoredChord => ({
  ...(chord.key ? { key: chord.key } : {}), ...(chord.code ? { code: chord.code } : {}),
  ...(chord.mod ? { mod: true } : {}), ...(chord.shift ? { shift: true } : {}), ...(chord.alt ? { alt: true } : {}),
});

export default function KeyboardPage(props: SettingsPageProps) {
  const { locale, mac } = props;
  const zh = locale === "zh";
  const bindings = useEffectiveShortcuts();
  const [overrides] = usePreference("keyboard.overrides");
  const [sendKey] = usePreference("general.sendKey");
  const [query, setQuery] = useState("");
  const conflicts = useMemo(() => findShortcutConflicts(bindings), [bindings]);
  const clashes = (id: string) => [...new Set(conflicts.filter((conflict) => (conflict.ids as string[]).includes(id))
    .flatMap((conflict) => [...conflict.ids.filter((other) => other !== id), ...conflict.references]))];

  const write = (next: Record<string, StoredChord | null>) => setPreference("keyboard.overrides", next);
  const set = (id: string, chord: Chord | null, unbind: readonly string[] = []) => {
    const next = { ...getPreferences()["keyboard.overrides"] };
    const defaults = WORKBENCH_SHORTCUTS.find((binding) => binding.id === id)?.chords ?? [];
    // Recording the default chord again is the same as resetting.
    if (chord && defaults.length === 1 && formatChord(defaults[0]) === formatChord(chord)) delete next[id];
    else next[id] = chord ? toStored(chord) : null;
    for (const other of unbind) next[other] = null;
    write(next);
  };
  const reset = (id: string) => { const next = { ...getPreferences()["keyboard.overrides"] }; delete next[id]; write(next); };

  const displayLabel = (id: (typeof bindings)[number]["id"]) => {
    const label = shortcutLabel(id, locale);
    return zh ? unifyZhGlossary(label) : label;
  };
  const displayWhen = (id: (typeof bindings)[number]["id"]) => {
    const when = shortcutWhen(id, locale);
    return when && zh ? unifyZhGlossary(when) : when;
  };
  const text = (binding: (typeof bindings)[number]) => `${displayLabel(binding.id)} ${displayWhen(binding.id) ?? ""} ${SHORTCUT_SEARCH_SYNONYMS[binding.id] ?? ""} ${binding.chords.map((chord) => formatChord(chord)).join(" ")}`;
  const shown = bindings.filter((binding) => matchesWorkbenchQuery(query, text(binding)));
  const references = REFERENCE_SHORTCUTS.filter((reference) => matchesWorkbenchQuery(query, reference.label[locale], reference.when?.[locale] ?? ""));
  const composerKeys = composerKeyReferences(sendKey);
  const changed = Object.keys(overrides).length;

  return (
    <>
      <div className="wb-keyboard-toolbar">
        <label className="wb-search-field">
          <Search size={14} strokeWidth={1.75} aria-hidden="true" />
          <input type="search" role="searchbox" value={query} placeholder={zh ? "按名称或按键搜索" : "Search by name or key"}
            aria-label={zh ? "搜索快捷键" : "Search shortcuts"} onChange={(event) => setQuery(event.currentTarget.value)} />
        </label>
        <button type="button" className="wb-btn" disabled={!changed} data-setting="keyboard.reset" onClick={() => write({})}>
          <RotateCcw size={14} strokeWidth={1.75} aria-hidden="true" />{zh ? "全部恢复默认" : "Reset all"}
        </button>
      </div>
      {SHORTCUT_GROUPS.map((group) => {
        const rows = shown.filter((binding) => binding.group === group);
        const refs = references.filter((reference) => reference.group === group);
        if (!rows.length && !refs.length) return null;
        return (
          <SettingSection key={group} title={groupLabel(group, locale)} id={`keyboard-${group}`}>
            {rows.map((binding) => (
              <SettingRow key={binding.id} id={`shortcut.${binding.id}`} locale={locale} label={displayLabel(binding.id)} description={displayWhen(binding.id) ?? ""}>
                <ShortcutRecorder id={binding.id} bindings={bindings} overridden={Object.hasOwn(overrides, binding.id)} fixed={isFixedShortcut(binding.id)}
                  mac={mac} locale={locale} conflictWith={clashes(binding.id)} onSet={(chord, unbind) => set(binding.id, chord, unbind)}
                  onReset={() => reset(binding.id)} />
              </SettingRow>
            ))}
            {refs.map((reference) => {
              const keys = reference.id === "send" ? composerKeys.send : reference.id === "newline" ? composerKeys.newline : reference.keys;
              return (
                <SettingRow key={reference.id} id={`shortcut.${reference.id}`} locale={locale} label={reference.label[locale]}
                  description={reference.id === "send" || reference.id === "newline"
                    ? (zh ? "在“通用 › 发送消息”中更改。" : "Change it in General › Send messages with.") : reference.when?.[locale] ?? ""}>
                  <div className="wb-shortcut-recorder"><div className="wb-shortcut-recorder-main">
                    <span className="wb-shortcut-chord is-fixed">
                      <KeycapList alternatives={keys.map((sequence) => sequence.map((chord) => chordKeys(chord, mac)))} />
                    </span>
                    <span className="wb-shortcut-tail"><ShortcutLock label={zh ? "这个快捷键不能修改" : "This shortcut cannot be changed"} /></span>
                  </div></div>
                </SettingRow>
              );
            })}
          </SettingSection>
        );
      })}
      {!shown.length && !references.length ? <p className="wb-setting-empty" role="status">{zh ? "没有匹配的快捷键。" : "No matching shortcuts."}</p> : null}
    </>
  );
}
