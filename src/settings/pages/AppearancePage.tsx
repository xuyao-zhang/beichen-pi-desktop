import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Check } from "lucide-react";
import type { Locale } from "../../types.ts";
import { switchThemeAtomically } from "../../themeSwitch";
import { usePluginSnapshot } from "../../plugins/usePlugins.ts";
import { DARK_THEMES, MONO_STACK, resolveTheme, UI_STACK, type ThemeId } from "../preferences.ts";
import { setPreferences, useMediaQuery, usePreference, usePreferences } from "../usePreferences.ts";
import { ColorSwatches, FontField, Segmented, Select, SettingRow, SettingSection, Slider, Switch, useRowIds } from "../controls/index.ts";
import { ACCENT_SWATCHES, BUILTIN_THEMES, pluginPreview, type ThemePreview } from "../themes.ts";
import type { SettingsPageProps } from "../pageTypes.ts";
import { CustomThemeBuilder } from "./CustomThemeBuilder.tsx";
import { ThemeMiniature } from "./ThemeMiniature.tsx";
import { useThemeArt } from "../themeArt.ts";

interface GalleryTheme {
  id: ThemeId; mode: "light" | "dark"; label: string; description: string; preview: ThemePreview; source?: string;
  group: "neutral" | "mine" | "art";
}

/** The built-in themes (neutral, then art), then the person's own and plugin themes. */
function useGalleryThemes(locale: Locale): GalleryTheme[] {
  const snapshot = usePluginSnapshot();
  const [custom] = usePreference("appearance.customThemes");
  const builtIn = BUILTIN_THEMES.map((theme): GalleryTheme => ({ id: theme.id, mode: theme.mode, label: theme.label[locale],
    description: theme.description[locale], preview: theme.preview, group: theme.art ? "art" : "neutral" }));
  const names = new Map(snapshot.plugins.map((plugin) => [plugin.id, plugin.name]));
  const mine = custom.map((theme): GalleryTheme => ({ id: theme.id, mode: theme.mode, label: theme.label, description: "",
    preview: pluginPreview(theme.tokens, theme.mode), source: locale === "zh" ? "自定义" : "Custom", group: "mine" }));
  const plugins = snapshot.themes.map((theme): GalleryTheme => ({ id: theme.id, mode: theme.mode, label: theme.label, description: "",
    preview: pluginPreview(theme.tokens, theme.mode), source: names.get(theme.pluginId) ?? theme.pluginId, group: "mine" }));
  return [...builtIn.filter((theme) => theme.group === "neutral"), ...builtIn.filter((theme) => theme.group === "art"), ...mine, ...plugins];
}

/** A colour token of the shell as #rrggbb (the canvas behind the content, for contrast checks). */
function useShellColor(token: string, revision: unknown) {
  const [value, setValue] = useState("");
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const shell = document.querySelector(".app-shell");
      const raw = shell ? getComputedStyle(shell).getPropertyValue(token).trim() : "";
      const context = document.createElement("canvas").getContext("2d");
      if (!raw || !context) { setValue(""); return; }
      context.fillStyle = "#000000";
      context.fillStyle = raw;
      setValue(/^#[0-9a-f]{6}$/i.test(context.fillStyle) ? context.fillStyle : "");
    });
    return () => cancelAnimationFrame(frame);
  }, [token, revision]);
  return value;
}

function ThemeTile({ theme, checked, onPick, tabIndex, locale }: { theme: GalleryTheme; checked: boolean; onPick: () => void; tabIndex: number; locale: Locale }) {
  const { preview } = theme;
  const art = useThemeArt(theme.group === "art" ? theme.id : undefined);
  const caption = [theme.mode === "dark" ? (locale === "zh" ? "深色" : "Dark") : (locale === "zh" ? "浅色" : "Light"),
    theme.group === "art" ? (locale === "zh" ? "插画" : "Art") : theme.source].filter(Boolean).join(" · ");
  return (
    <button type="button" role="radio" aria-checked={checked} tabIndex={tabIndex} className={`wb-theme-tile${checked ? " is-checked" : ""}`}
      data-theme-id={theme.id} onClick={onPick} aria-label={theme.source ? `${theme.label} · ${theme.source}` : theme.label}
      aria-description={theme.description || undefined}>
      <span className="wb-theme-preview-frame"><ThemeMiniature preview={preview} art={art} />
        {checked ? <span className="wb-theme-check" aria-hidden="true"><Check size={12} strokeWidth={2.25} /></span> : null}</span>
      <span className="wb-theme-name">
        <span className="wb-theme-title">{theme.label}</span>
        <small title={caption}>{caption}</small>
      </span>
    </button>
  );
}

function ThemeGallery({ themes, value, onPick, locale }: { themes: GalleryTheme[]; value: ThemeId; onPick: (theme: GalleryTheme) => void; locale: Locale }) {
  const { labelId, descriptionId } = useRowIds();
  const group = useRef<HTMLDivElement>(null);
  const index = Math.max(0, themes.findIndex((theme) => theme.id === value));
  const move = (event: KeyboardEvent) => {
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const target = (index + step + themes.length) % themes.length;
    onPick(themes[target]);
    group.current?.querySelectorAll<HTMLButtonElement>("[role=radio]")[target]?.focus();
  };
  const tiles = (list: GalleryTheme[]) => list.map((theme) => {
    const position = themes.indexOf(theme);
    return <ThemeTile key={theme.id} theme={theme} checked={position === index && theme.id === value}
      tabIndex={position === index ? 0 : -1} onPick={() => onPick(theme)} locale={locale} />;
  });
  const builtIn = themes.filter((theme) => theme.group !== "mine");
  const extra = themes.filter((theme) => theme.group === "mine");
  return (
    <div ref={group} className="wb-theme-gallery" role="radiogroup" aria-labelledby={labelId} aria-describedby={descriptionId} onKeyDown={move}>
      <div>
        {extra.length ? <p className="wb-theme-group-title">{locale === "zh" ? "内置" : "Built in"}</p> : null}
        <div className="wb-theme-grid">{tiles(builtIn)}</div>
      </div>
      {extra.length ? <div>
        <p className="wb-theme-group-title">{locale === "zh" ? "插件和自定义" : "Plugins and custom"}</p>
        <div className="wb-theme-grid">{tiles(extra)}</div>
      </div> : null}
    </div>
  );
}

export default function AppearancePage(props: SettingsPageProps) {
  const { locale } = props;
  const zh = locale === "zh";
  const prefs = usePreferences();
  const systemDark = useMediaQuery("(prefers-color-scheme: dark)");
  const themes = useGalleryThemes(locale);
  const current = resolveTheme(prefs, systemDark);
  const currentTheme = themes.find((theme) => theme.id === current) ?? themes[0];
  const dark = currentTheme.mode === "dark" || DARK_THEMES.has(current);
  const canvas = useShellColor("--wb-canvas", `${current}|${prefs["appearance.accent"]}`);
  const [accent, setAccent] = usePreference("appearance.accent");
  const [uiFont, setUiFont] = usePreference("appearance.uiFont");
  const [codeFont, setCodeFont] = usePreference("appearance.codeFont");
  const [uiSize, setUiSize] = usePreference("appearance.uiFontSize");
  const [codeSize, setCodeSize] = usePreference("appearance.codeFontSize");
  const [lineHeight, setLineHeight] = usePreference("appearance.lineHeight");
  const [density, setDensity] = usePreference("appearance.density");
  const [width, setWidth] = usePreference("appearance.transcriptWidth");
  const [motion, setMotion] = usePreference("appearance.motion");
  const follow = prefs["appearance.followSystem"];

  const pick = (theme: GalleryTheme) => switchThemeAtomically(() => {
    // While following the system, a theme fills the slot of its own mode.
    if (follow) setPreferences(theme.mode === "dark" ? { "appearance.darkTheme": theme.id } : { "appearance.lightTheme": theme.id });
    else setPreferences({ "appearance.theme": theme.id });
  });
  const themeOptions = (mode: "light" | "dark") => [...themes.filter((theme) => theme.mode === mode), ...themes.filter((theme) => theme.mode !== mode)]
    .map((theme) => ({ value: theme.id, label: theme.source ? `${theme.label} · ${theme.source}` : theme.label,
      group: theme.mode === mode ? (zh ? (mode === "dark" ? "深色主题" : "浅色主题") : (mode === "dark" ? "Dark themes" : "Light themes")) : (zh ? "其他" : "Other") }));

  return (
    <>
      <SettingSection title={zh ? "主题" : "Theme"}>
        <SettingRow id="appearance.theme" locale={locale} stack hideLabel={!follow}
          description={follow ? (zh ? "正在跟随系统：点按主题会替换同一模式下使用的主题。" : "Following the system: picking a theme replaces the one used for its mode.") : undefined}>
          <ThemeGallery themes={themes} value={current} onPick={pick} locale={locale} />
        </SettingRow>
        <SettingRow id="appearance.followSystem" locale={locale}>
          <Switch checked={follow} onChange={(checked) => switchThemeAtomically(() => setPreferences(checked
            ? { "appearance.followSystem": true, ...(currentTheme.mode === "dark" ? { "appearance.darkTheme": current } : { "appearance.lightTheme": current }) }
            : { "appearance.followSystem": false, "appearance.theme": current }))} />
        </SettingRow>
        {follow ? <>
          <SettingRow id="appearance.lightTheme" locale={locale}>
            <Select value={prefs["appearance.lightTheme"]} options={themeOptions("light")}
              onChange={(value) => switchThemeAtomically(() => setPreferences({ "appearance.lightTheme": value }))} />
          </SettingRow>
          <SettingRow id="appearance.darkTheme" locale={locale}>
            <Select value={prefs["appearance.darkTheme"]} options={themeOptions("dark")}
              onChange={(value) => switchThemeAtomically(() => setPreferences({ "appearance.darkTheme": value }))} />
          </SettingRow>
        </> : null}
      </SettingSection>

      <SettingSection title={zh ? "颜色与文字" : "Color and text"}>
        <SettingRow id="appearance.accent" locale={locale}>
          <ColorSwatches value={accent} onChange={setAccent} locale={locale} dark={dark} background={canvas}
            themeAccent={currentTheme.preview.accent} swatches={ACCENT_SWATCHES.map((swatch) => ({ value: swatch.value, label: swatch.label[locale] }))} />
        </SettingRow>
        <SettingRow id="appearance.uiFontSize" locale={locale}>
          <Slider value={uiSize} min={12} max={16} onChange={setUiSize} />
        </SettingRow>
        <SettingRow id="appearance.density" locale={locale}>
          <Segmented value={density} onChange={setDensity} options={[
            { value: "compact", label: zh ? "紧凑" : "Compact" }, { value: "comfortable", label: zh ? "适中" : "Comfortable" }, { value: "spacious", label: zh ? "宽松" : "Spacious" }]} />
        </SettingRow>
        <SettingRow id="appearance.uiFont" locale={locale}>
          <FontField value={uiFont} onChange={setUiFont} locale={locale} stack={UI_STACK} />
        </SettingRow>
        <SettingRow id="appearance.codeFont" locale={locale}>
          <FontField value={codeFont} onChange={setCodeFont} locale={locale} stack={MONO_STACK} mono />
        </SettingRow>
        <SettingRow id="appearance.codeFontSize" locale={locale}>
          <Slider value={codeSize} min={11} max={16} onChange={setCodeSize} />
        </SettingRow>
        <SettingRow id="appearance.lineHeight" locale={locale}>
          <Segmented value={lineHeight} onChange={setLineHeight} options={[
            { value: "compact", label: zh ? "紧凑" : "Tight" }, { value: "normal", label: zh ? "标准" : "Normal" }, { value: "relaxed", label: zh ? "宽松" : "Relaxed" }]} />
        </SettingRow>
      </SettingSection>

      <SettingSection title={zh ? "阅读与动画" : "Reading and motion"}>
        <SettingRow id="appearance.transcriptWidth" locale={locale}>
          <Segmented value={width} onChange={setWidth} options={[
            { value: "narrow", label: zh ? "窄" : "Narrow" }, { value: "medium", label: zh ? "适中" : "Medium" }, { value: "wide", label: zh ? "宽" : "Wide" },
            { value: "full", label: zh ? "铺满" : "Full" }]} />
        </SettingRow>
        <SettingRow id="appearance.motion" locale={locale}>
          <Segmented value={motion} onChange={setMotion} options={[
            { value: "system", label: zh ? "跟随系统" : "System" }, { value: "reduce", label: zh ? "减少" : "Reduce" }, { value: "full", label: zh ? "完整" : "Full" }]} />
        </SettingRow>
      </SettingSection>

      <SettingSection title={zh ? "自定义主题" : "Custom theme"}>
        <CustomThemeBuilder locale={locale} />
      </SettingSection>
    </>
  );
}
