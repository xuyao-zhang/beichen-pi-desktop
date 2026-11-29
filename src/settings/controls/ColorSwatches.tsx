import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Check, Plus, TriangleAlert } from "lucide-react";
import type { Locale } from "../../types.ts";
import { accentTokens, contrastRatio } from "../preferences.ts";
import { safeAccent } from "../themeBuilder.ts";
import { useRowIds } from "./SettingRow.tsx";

export interface Swatch { value: string; label: string }

const COPY = {
  zh: {
    themeDefault: "跟随主题", custom: "自定义颜色", hex: "十六进制颜色", invalid: "请输入 #rrggbb 格式的颜色。",
    lowText: (ratio: string) => `对比度 ${ratio}:1，焦点框和选中标记可能难以看清。`,
    lowButton: (ratio: string) => `按钮上的文字对比度 ${ratio}:1，文字可能难以阅读。`,
    useAdjusted: (hex: string) => `改用 ${hex}`,
  },
  en: {
    themeDefault: "Follow the theme", custom: "Custom colour", hex: "Hex colour", invalid: "Enter a colour as #rrggbb.",
    lowText: (ratio: string) => `Contrast ${ratio}:1: focus rings and selection marks may be hard to see.`,
    lowButton: (ratio: string) => `Text on buttons reads at ${ratio}:1 and may be hard to read.`,
    useAdjusted: (hex: string) => `Use ${hex}`,
  },
} as const;

const HEX = /^#[0-9a-f]{6}$/i;

/** Contrast warnings for an accent on a background, or [] when it reads well. */
export function accentWarnings(accent: string, background: string, dark: boolean, locale: Locale) {
  if (!HEX.test(accent) || !HEX.test(background)) return [];
  const text = COPY[locale];
  const warnings: string[] = [];
  const onCanvas = contrastRatio(accent, background);
  if (onCanvas < 3) warnings.push(text.lowText(onCanvas.toFixed(1)));
  const onAccent = contrastRatio(accent, accentTokens(accent, dark)["--wb-accent-text"]);
  if (onAccent < 4.5) warnings.push(text.lowButton(onAccent.toFixed(1)));
  return warnings;
}

/**
 * Theme default plus a row of swatches (a radio group: arrows move and choose) and a custom colour, typed as hex
 * or picked with the system colour dialog. Shows a contrast warning against the current background.
 */
export function ColorSwatches({ value, swatches, themeAccent, background, dark, onChange, locale }: {
  value: string;
  swatches: readonly Swatch[];
  /** The theme's own accent, shown on the default swatch. */
  themeAccent: string;
  /** The current canvas colour, for the contrast check. */
  background: string;
  dark: boolean;
  onChange: (value: string) => void;
  locale: Locale;
}) {
  const text = COPY[locale];
  const { labelId, descriptionId } = useRowIds();
  const [draft, setDraft] = useState(value);
  const [invalid, setInvalid] = useState(false);
  useEffect(() => { setDraft(value); setInvalid(false); }, [value]);
  const group = useRef<HTMLDivElement>(null);
  const choices = [{ value: "", label: text.themeDefault }, ...swatches];
  const isCustom = value !== "" && !swatches.some((swatch) => swatch.value.toLowerCase() === value.toLowerCase());
  const [customOpen, setCustomOpen] = useState(isCustom);
  const index = choices.findIndex((choice) => choice.value.toLowerCase() === value.toLowerCase());
  const move = (event: KeyboardEvent) => {
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const target = ((index < 0 ? 0 : index) + step + choices.length) % choices.length;
    onChange(choices[target].value);
    group.current?.querySelectorAll<HTMLButtonElement>("[role=radio]")[target]?.focus();
  };
  const commit = (next: string) => {
    const normalized = next.trim().startsWith("#") ? next.trim() : `#${next.trim()}`;
    if (HEX.test(normalized)) { setInvalid(false); onChange(normalized.toLowerCase()); } else setInvalid(true);
  };
  const warnings = accentWarnings(value, background, dark, locale);
  // The closest accent that reads at 3:1 on this canvas with 4.5:1 text on it (same hue, lightness moved).
  const adjusted = warnings.length && HEX.test(background) ? safeAccent(value, background, dark) : undefined;
  return (
    <div className="wb-swatches">
      <div className="wb-swatch-line">
      <div ref={group} className="wb-swatch-row" role="radiogroup" aria-labelledby={labelId} aria-describedby={descriptionId} onKeyDown={move}>
        {choices.map((choice, position) => {
          const checked = position === index;
          const colour = choice.value || themeAccent;
          return (
            <button key={choice.value || "default"} type="button" role="radio" aria-checked={checked} aria-label={choice.label} title={choice.label}
              tabIndex={checked || (index < 0 && position === 0) ? 0 : -1} className={`wb-swatch${choice.value ? "" : " is-default"}`}
              style={{ background: colour }} onClick={() => onChange(choice.value)}>
              {checked && choice.value ? <Check size={12} strokeWidth={2.25} aria-hidden="true" style={{ color: accentTokens(colour, dark)["--wb-accent-text"] }} /> : null}
            </button>
          );
        })}
      </div>
        <button type="button" className={`wb-swatch wb-swatch-add${isCustom ? " is-active" : ""}`} aria-label={text.custom} title={text.custom}
          aria-expanded={customOpen} style={isCustom ? { background: value, borderStyle: "solid" } : undefined} onClick={() => setCustomOpen((open) => !open)}>
          {isCustom ? null : <Plus size={12} strokeWidth={2} aria-hidden="true" />}
        </button>
      </div>
      {customOpen ? <div className="wb-swatch-custom">
        <input type="color" aria-label={text.custom} value={HEX.test(draft) ? draft : themeAccent}
          onChange={(event) => onChange(event.currentTarget.value.toLowerCase())} />
        <input type="text" className="wb-input wb-hex-input" aria-label={text.hex} spellCheck={false} maxLength={7} placeholder="#d97757"
          value={draft} aria-invalid={invalid || undefined}
          onChange={(event) => setDraft(event.currentTarget.value)}
          onBlur={() => { if (draft && draft !== value) commit(draft); }}
          onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); commit(draft); } }} />
      </div> : null}
      {invalid ? <p className="wb-setting-warning" role="alert">{text.invalid}</p> : null}
      {warnings.map((warning) => <p key={warning} className="wb-setting-warning" role="status"><TriangleAlert size={14} aria-hidden="true" />{warning}</p>)}
      {adjusted && adjusted !== value.toLowerCase() ? (
        <button type="button" className="wb-btn wb-btn--ghost wb-swatch-adjusted" onClick={() => onChange(adjusted)}>
          <span className="wb-swatch is-small" style={{ background: adjusted }} aria-hidden="true" />{text.useAdjusted(adjusted)}
        </button>
      ) : null}
    </div>
  );
}
