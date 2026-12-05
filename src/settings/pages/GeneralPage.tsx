import { lazy, Suspense, useRef, useState } from "react";
import { PathText } from "../PathText.tsx";
import { Download, FolderOpen, Plus, Upload } from "lucide-react";
import { notificationSettingsCopy, WorkbenchNotificationSettings } from "../../WorkbenchNotificationSettings";
import { getPreferences, setPreferences, usePreference } from "../usePreferences.ts";
import { serializePreferences, type PreferenceKey, type Preferences } from "../preferences.ts";
import { parsePreferences } from "../preferenceSchema.ts";
import { Segmented, SettingRow, SettingSection, Switch } from "../controls/index.ts";
import type { SettingsPageProps } from "../pageTypes.ts";

const QuickChatSettings = lazy(() => import("../../ambient/QuickChatSettings"));

/** Restores the preferences a file names; values that do not validate keep their current setting. */
export function importPreferences(text: string): number {
  const raw = JSON.parse(text) as Record<string, unknown>;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("shape");
  const values = (raw.preferences && typeof raw.preferences === "object" ? raw.preferences : raw) as Record<string, unknown>;
  const parsed = parsePreferences(JSON.stringify(values));
  const patch = Object.fromEntries(Object.keys(values).filter((key) => key in parsed)
    .map((key) => [key, parsed[key as PreferenceKey]])) as Partial<Preferences>;
  setPreferences(patch);
  return Object.keys(patch).length;
}

export default function GeneralPage(props: SettingsPageProps) {
  const { locale, mac } = props;
  const zh = locale === "zh";
  const [language, setLanguage] = usePreference("general.locale");
  const [sendKey, setSendKey] = usePreference("general.sendKey");
  const [followUp, setFollowUp] = usePreference("general.followUp");
  const [preventSleep, setPreventSleep] = usePreference("general.preventSleep");
  const [restoreLastSession, setRestoreLastSession] = usePreference("general.restoreLastSession");
  const [backupNote, setBackupNote] = useState<{ ok: boolean; text: string }>();
  const file = useRef<HTMLInputElement>(null);

  const onRestoreLastSession = (enabled: boolean) => {
    setRestoreLastSession(enabled);
    const appApi = (window as unknown as { beichen?: { app?: { setRestoreLastSession?: (value: boolean) => Promise<unknown> | void } } }).beichen?.app;
    void appApi?.setRestoreLastSession?.(enabled);
  };

  const exportFile = () => {
    const body = JSON.stringify({ app: "beichen-pi", version: 1, preferences: JSON.parse(serializePreferences(getPreferences())) }, null, 2);
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([body], { type: "application/json" }));
    link.download = "beichen-settings.json";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
  };
  const importFile = async (chosen: File | undefined) => {
    if (!chosen) return;
    try {
      const count = importPreferences(await chosen.text());
      setBackupNote({ ok: true, text: zh ? `已导入 ${count} 项设置。` : `Imported ${count} settings.` });
    } catch {
      setBackupNote({ ok: false, text: zh ? "这个文件不是北辰 Pi 的设置文件。" : "This file is not a 北辰 Pi settings file." });
    }
  };

  return (
    <>
      <SettingSection title={zh ? "语言与输入" : "Language and input"}>
        <SettingRow id="general.locale" locale={locale}>
          <Segmented value={language} onChange={setLanguage} options={[{ value: "zh", label: "中文" }, { value: "en", label: "English" }]} />
        </SettingRow>
        <SettingRow id="general.sendKey" locale={locale}>
          <Segmented value={sendKey} onChange={setSendKey}
            options={[{ value: "enter", label: "Enter" }, { value: "mod-enter", label: mac ? "⌘ Enter" : "Ctrl+Enter" }]} />
        </SettingRow>
        <SettingRow id="general.followUp" locale={locale}>
          <Segmented value={followUp} onChange={setFollowUp}
            options={[{ value: "steer", label: zh ? "立即发送" : "Send now" }, { value: "queue", label: zh ? "排队" : "Queue" }]} />
        </SettingRow>
      </SettingSection>

      <SettingSection title={zh ? "工作区与窗口" : "Workspace and windows"}>
        <SettingRow id="general.workspace" locale={locale}
          description={<PathText path={props.config.cwd} />}>
          <button type="button" className="wb-btn" onClick={props.onPickDirectory}><FolderOpen size={14} strokeWidth={1.75} aria-hidden="true" />{zh ? "更改…" : "Change…"}</button>
        </SettingRow>
        <SettingRow id="general.newWindow" locale={locale}>
          <button type="button" className="wb-btn" onClick={props.onNewWindow}><Plus size={14} strokeWidth={1.75} aria-hidden="true" />{zh ? "打开新窗口" : "Open a new window"}</button>
        </SettingRow>
        <SettingRow id="general.restoreLastSession" locale={locale}>
          <Switch checked={restoreLastSession} onChange={onRestoreLastSession} />
        </SettingRow>
        {window.beichen?.setPreventSleep ? (
          <SettingRow id="general.preventSleep" locale={locale}><Switch checked={preventSleep} onChange={setPreventSleep} /></SettingRow>
        ) : null}
      </SettingSection>

      {window.beichen?.notifications ? (
        <SettingSection title={notificationSettingsCopy(locale).title} description={notificationSettingsCopy(locale).description}>
          <WorkbenchNotificationSettings locale={locale} id="general.notifications" />
        </SettingSection>
      ) : null}

      {window.beichen?.ambient ? (
        <div data-setting="general.quickChat">
          <Suspense fallback={null}>
            <QuickChatSettings locale={locale} />
          </Suspense>
        </div>
      ) : null}

      <SettingSection title={zh ? "设置与备份" : "Setup and backup"}>
        {props.onRunSetup ? (
          <SettingRow id="general.setup" locale={locale}>
            <button type="button" className="wb-btn" onClick={props.onRunSetup}>{zh ? "重新运行设置" : "Run setup again"}</button>
          </SettingRow>
        ) : null}
        <SettingRow id="general.backup" locale={locale}
          aside={backupNote ? <span className={backupNote.ok ? "wb-setting-note" : "wb-setting-error"} role="status">{backupNote.text}</span> : undefined}>
          <div className="wb-inline-controls">
            <button type="button" className="wb-btn" onClick={exportFile}><Download size={14} strokeWidth={1.75} aria-hidden="true" />{zh ? "导出" : "Export"}</button>
            <button type="button" className="wb-btn" onClick={() => file.current?.click()}><Upload size={14} strokeWidth={1.75} aria-hidden="true" />{zh ? "导入…" : "Import…"}</button>
            <input ref={file} type="file" accept="application/json,.json" hidden onChange={(event) => { void importFile(event.currentTarget.files?.[0]); event.currentTarget.value = ""; }} />
          </div>
        </SettingRow>
      </SettingSection>
    </>
  );
}
