import { useEffect, useMemo, useState } from "react";
import { RotateCcw, TriangleAlert } from "lucide-react";
import type { Locale } from "../../types.ts";
import { isValidPreference } from "../preferenceSchema.ts";
import { useRowIds } from "./SettingRow.tsx";

const COPY = {
  zh: {
    system: "系统默认", placeholder: "字体名称，例如 霞鹜文楷", reset: "恢复系统默认", invalid: "字体名称不能包含 ; { } < > \\ 或引号。",
    missing: "这台电脑上没有找到这个字体，正在使用默认字体。",
    sample: "北辰 Pi 帮你读代码、改文件、跑测试。The quick brown fox 0123456789",
    codeSample: "const answer = items.filter((x) => x.ok).length; // 0O 1lI",
  },
  en: {
    system: "System default", placeholder: "Font name, for example Inter", reset: "Use the system default", invalid: "A font name cannot contain ; { } < > \\ or quotes.",
    missing: "This font was not found on this computer, so the default is shown.",
    sample: "Beichen Pi reads code, edits files and runs tests. 北辰 0123456789",
    codeSample: "const answer = items.filter((x) => x.ok).length; // 0O 1lI",
  },
} as const;

/** True when the browser can render `family` (its width differs from the generic fallbacks). */
export function fontAvailable(family: string) {
  if (!family || typeof document === "undefined") return true;
  const context = document.createElement("canvas").getContext("2d");
  if (!context) return true;
  const probe = "mmmmmmmmmmlli10OQ北辰";
  return ["monospace", "serif", "sans-serif"].some((generic) => {
    context.font = `32px ${generic}`;
    const base = context.measureText(probe).width;
    context.font = `32px "${family}", ${generic}`;
    return context.measureText(probe).width !== base;
  });
}

/** A font name with a live sample in that font; empty means the system default stack. */
export function FontField({ value, onChange, locale, mono, stack }: {
  value: string;
  onChange: (value: string) => void;
  locale: Locale;
  mono?: boolean;
  /** The default stack, used behind the chosen font in the sample. */
  stack: string;
}) {
  const text = COPY[locale];
  const { labelId, descriptionId } = useRowIds();
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const valid = draft === "" || isValidPreference(mono ? "appearance.codeFont" : "appearance.uiFont", draft.trim());
  const installed = useMemo(() => (valid && draft.trim() ? fontAvailable(draft.trim()) : true), [draft, valid]);
  const commit = () => { if (valid && draft.trim() !== value) onChange(draft.trim()); };
  const family = valid && draft.trim() ? `"${draft.trim()}", ${stack}` : stack;
  return (
    <div className="wb-font-field">
      <div className="wb-font-input">
        <input type="text" className="wb-input" value={draft} placeholder={`${text.system} · ${text.placeholder}`} spellCheck={false} maxLength={80}
          aria-labelledby={labelId} aria-describedby={descriptionId} aria-invalid={!valid || undefined}
          onChange={(event) => setDraft(event.currentTarget.value)} onBlur={commit}
          onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); commit(); } }} />
        {value ? <button type="button" className="wb-icon-button" aria-label={text.reset} title={text.reset} onClick={() => onChange("")}>
          <RotateCcw size={14} strokeWidth={1.75} aria-hidden="true" />
        </button> : null}
      </div>
      <p className={`wb-font-sample${mono ? " is-mono" : ""}`} style={{ fontFamily: family }} aria-hidden="true">{mono ? text.codeSample : text.sample}</p>
      {!valid ? <p className="wb-setting-warning" role="alert">{text.invalid}</p>
        : !installed ? <p className="wb-setting-warning" role="status"><TriangleAlert size={14} aria-hidden="true" />{text.missing}</p> : null}
    </div>
  );
}
