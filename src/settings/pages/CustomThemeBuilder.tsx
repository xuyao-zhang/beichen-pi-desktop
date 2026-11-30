import { useMemo, useState } from "react";
import { Check, Copy, Trash2, TriangleAlert, Upload } from "lucide-react";
import type { Locale } from "../../types.ts";
import { switchThemeAtomically } from "../../themeSwitch";
import type { CustomTheme } from "../preferences.ts";
import { getPreferences, setPreferences, usePreference } from "../usePreferences.ts";
import { Segmented, SettingRow, Slider } from "../controls/index.ts";
import { auditPalette, customThemeId, exportTheme, generatePalette, importTheme, safeAccent } from "../themeBuilder.ts";
import { pluginPreview } from "../themes.ts";
import { ThemeMiniature } from "./ThemeMiniature.tsx";

const COPY = {
  zh: {
    create: "新建主题…", close: "收起", name: "名称", defaultName: "我的主题", base: "底色", accent: "强调色", mode: "模式",
    auto: "按底色", light: "浅色", dark: "深色", contrast: "对比度", save: "保存并使用", saved: "已保存的自定义主题",
    use: "使用", remove: "删除", export: "复制为插件主题 JSON", copied: "已复制", importLabel: "粘贴主题 JSON", importButton: "导入",
    passes: "所有文字对比度不低于 4.5:1，输入框边框不低于 3:1。",
    adjusted: (from: string, to: string) => `强调色 ${from} 在这个底色上不够清楚，已调整为 ${to}。`,
    errors: { json: "这不是有效的 JSON。", shape: "需要包含 mode 和 tokens 的主题，或 beichen-plugin.json 的 contributes.themes。",
      token: (name?: string) => `不支持的颜色或令牌：${name ?? ""}`, contrast: (detail?: string) => `对比度不足：${detail ?? ""}` },
    imported: "已导入并使用。",
  },
  en: {
    create: "New theme…", close: "Close", name: "Name", defaultName: "My theme", base: "Base color", accent: "Accent", mode: "Mode",
    auto: "From base", light: "Light", dark: "Dark", contrast: "Contrast", save: "Save and use", saved: "Saved custom themes",
    use: "Use", remove: "Delete", export: "Copy as plugin theme JSON", copied: "Copied", importLabel: "Paste theme JSON", importButton: "Import",
    passes: "Every text color reads at 4.5:1 or more, input borders at 3:1 or more.",
    adjusted: (from: string, to: string) => `The accent ${from} is hard to see on this base, so it was adjusted to ${to}.`,
    errors: { json: "This is not valid JSON.", shape: "Paste a theme with mode and tokens, or the contributes.themes part of a beichen-plugin.json.",
      token: (name?: string) => `Unsupported color or token: ${name ?? ""}`, contrast: (detail?: string) => `Not enough contrast: ${detail ?? ""}` },
    imported: "Imported and applied.",
  },
} as const;

const HEX = /^#[0-9a-f]{6}$/i;

function ColourInput({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  const [draft, setDraft] = useState(value);
  return (
    <label className="wb-builder-colour">
      <span>{label}</span>
      <span className="wb-builder-colour-inputs">
        <input type="color" value={value} aria-label={label} onChange={(event) => { setDraft(event.currentTarget.value); onChange(event.currentTarget.value); }} />
        <input type="text" className="wb-input wb-hex-input" value={draft} maxLength={7} spellCheck={false} aria-label={`${label} (hex)`}
          onChange={(event) => { setDraft(event.currentTarget.value); if (HEX.test(event.currentTarget.value)) onChange(event.currentTarget.value.toLowerCase()); }} />
      </span>
    </label>
  );
}

/** Settings › Appearance › Custom theme: base, accent and contrast generate an OKLCH palette that always meets WCAG AA. */
export function CustomThemeBuilder({ locale }: { locale: Locale }) {
  const text = COPY[locale];
  const [open, setOpen] = useState(false);
  const [themes] = usePreference("appearance.customThemes");
  const [contrast, setContrast] = usePreference("appearance.contrast");
  const [name, setName] = useState<string>(text.defaultName);
  const [base, setBase] = useState("#1c1c1b");
  const [accent, setAccent] = useState("#d97757");
  const [mode, setMode] = useState<"auto" | "light" | "dark">("auto");
  const [copied, setCopied] = useState<string>();
  const [pasted, setPasted] = useState("");
  const [importMessage, setImportMessage] = useState<{ ok: boolean; text: string }>();
  const palette = useMemo(() => generatePalette({ base, accent, contrast, mode: mode === "auto" ? undefined : mode }), [accent, base, contrast, mode]);
  const failures = auditPalette(palette.tokens);
  const adjusted = palette.tokens["--wb-accent"] !== accent.toLowerCase()
    ? safeAccent(accent, palette.tokens["--wb-canvas"], palette.mode === "dark") : undefined;

  // The theme is selected only when the list accepted it; a refused list must not leave the active theme pointing at nothing.
  const apply = (theme: CustomTheme) => {
    let saved = false;
    switchThemeAtomically(() => {
      const prefs = getPreferences();
      const list = prefs["appearance.customThemes"].filter((entry) => entry.id !== theme.id);
      const kept = [...list, theme].slice(-24);
      const patch: Parameters<typeof setPreferences>[0] = { "appearance.customThemes": kept };
      // The 25th theme pushes the oldest out; the follow-system pair must not keep pointing at it.
      if (!kept.some((entry) => entry.id === prefs["appearance.lightTheme"]) && list.some((entry) => entry.id === prefs["appearance.lightTheme"])) patch["appearance.lightTheme"] = "paper";
      if (!kept.some((entry) => entry.id === prefs["appearance.darkTheme"]) && list.some((entry) => entry.id === prefs["appearance.darkTheme"])) patch["appearance.darkTheme"] = "codex";
      setPreferences(patch);
      saved = getPreferences()["appearance.customThemes"].some((entry) => entry.id === theme.id);
      if (saved) setPreferences({ "appearance.theme": theme.id, "appearance.followSystem": false });
    });
    return saved;
  };
  const save = () => {
    const label = name.trim().slice(0, 60) || text.defaultName;
    apply({ id: customThemeId(label, themes), label, mode: palette.mode, tokens: palette.tokens, source: { base, accent, contrast } });
  };
  const remove = (theme: CustomTheme) => switchThemeAtomically(() => {
    const prefs = getPreferences();
    const patch: Parameters<typeof setPreferences>[0] = { "appearance.customThemes": prefs["appearance.customThemes"].filter((entry) => entry.id !== theme.id) };
    if (prefs["appearance.theme"] === theme.id) patch["appearance.theme"] = theme.mode === "dark" ? "codex" : "paper";
    if (prefs["appearance.lightTheme"] === theme.id) patch["appearance.lightTheme"] = "paper";
    if (prefs["appearance.darkTheme"] === theme.id) patch["appearance.darkTheme"] = "codex";
    setPreferences(patch);
  });
  const copy = async (theme: CustomTheme) => {
    try { await navigator.clipboard.writeText(exportTheme(theme)); setCopied(theme.id); window.setTimeout(() => setCopied(undefined), 1500); } catch { /* Clipboard denied. */ }
  };
  const runImport = () => {
    const result = importTheme(pasted, themes);
    if ("theme" in result) {
      if (!apply(result.theme)) { setImportMessage({ ok: false, text: text.errors.shape }); return; }
      setPasted(""); setImportMessage({ ok: true, text: text.imported }); return;
    }
    const message = result.error === "token" ? text.errors.token(result.detail) : result.error === "contrast" ? text.errors.contrast(result.detail) : text.errors[result.error];
    setImportMessage({ ok: false, text: message });
  };

  return (
    <SettingRow id="appearance.customTheme" locale={locale} stack>
      {open ? null : <button type="button" className="wb-btn" onClick={() => setOpen(true)}>{text.create}</button>}
      {open ? (
        <div className="wb-builder">
          <div className="wb-builder-form">
            <label className="wb-builder-colour"><span>{text.name}</span>
              <input type="text" className="wb-input" value={name} maxLength={60} onChange={(event) => setName(event.currentTarget.value)} /></label>
            <ColourInput label={text.base} value={base} onChange={setBase} />
            <ColourInput label={text.accent} value={accent} onChange={setAccent} />
            <div className="wb-builder-colour"><span id="wb-builder-mode">{text.mode}</span>
              <Segmented value={mode} onChange={setMode} label={text.mode} options={[{ value: "auto", label: text.auto }, { value: "light", label: text.light }, { value: "dark", label: text.dark }]} /></div>
            <div className="wb-builder-colour"><span>{text.contrast}</span><Slider value={contrast} min={0} max={100} step={5} unit="" onChange={setContrast} /></div>
          </div>
          <div className="wb-builder-preview">
            <ThemeMiniature preview={pluginPreview(palette.tokens, palette.mode)} />
            {failures.length ? <p className="wb-setting-error" role="alert">{failures[0]}</p>
              : <p className="wb-setting-note"><Check size={14} aria-hidden="true" />{text.passes}</p>}
            {adjusted ? <p className="wb-setting-warning" role="status"><TriangleAlert size={14} aria-hidden="true" />{text.adjusted(accent, adjusted)}</p> : null}
            <div className="wb-builder-actions">
              <button type="button" className="wb-btn wb-btn--ghost" onClick={() => setOpen(false)}>{text.close}</button>
              <button type="button" className="wb-btn wb-btn--primary" disabled={failures.length > 0} onClick={save}>{text.save}</button>
            </div>
          </div>
          <div className="wb-builder-import">
            <label htmlFor="wb-builder-import">{text.importLabel}</label>
            <textarea id="wb-builder-import" className="wb-input" rows={3} spellCheck={false} value={pasted}
              placeholder='{"contributes":{"themes":[{"id":"…","label":"…","mode":"dark","tokens":{"--wb-canvas":"#…"}}]}}'
              onChange={(event) => { setPasted(event.currentTarget.value); setImportMessage(undefined); }} />
            <div className="wb-builder-actions">
              {importMessage ? <p className={importMessage.ok ? "wb-setting-note" : "wb-setting-error"} role="status">{importMessage.text}</p> : null}
              <button type="button" className="wb-btn" disabled={!pasted.trim()} onClick={runImport}><Upload size={14} aria-hidden="true" />{text.importButton}</button>
            </div>
          </div>
        </div>
      ) : null}
      {themes.length ? (
        <div className="wb-builder-saved">
          <div className="wb-setting-label">{text.saved}</div>
          <ul>
            {themes.map((theme) => (
              <li key={theme.id}>
                <span className="wb-builder-dot" style={{ background: theme.tokens["--wb-canvas"], borderColor: theme.tokens["--wb-accent"] }} aria-hidden="true" />
                <span className="wb-builder-saved-name">{theme.label}</span>
                <button type="button" className="wb-btn wb-btn--ghost" onClick={() => apply(theme)}>{text.use}</button>
                <button type="button" className="wb-icon-btn" aria-label={`${text.export} · ${theme.label}`} title={text.export} onClick={() => void copy(theme)}>
                  {copied === theme.id ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}</button>
                <button type="button" className="wb-icon-btn" aria-label={`${text.remove} · ${theme.label}`} title={text.remove} onClick={() => remove(theme)}>
                  <Trash2 size={14} aria-hidden="true" /></button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </SettingRow>
  );
}
