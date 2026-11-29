import { useEffect, useState } from "react";
import type { Locale } from "./types";
import { SettingRow, Switch } from "./settings/controls/index.ts";

type Prefs = { finished: boolean; waiting: boolean; failed: boolean };
type Kind = keyof Prefs;

const copy = {
  en: {
    title: "Notifications",
    description: "Show a Windows notification when 北辰 Pi is not the window in front.",
    finished: "When a session finishes",
    waiting: "When a session needs you",
    failed: "When a session fails",
    loading: "Loading notification settings…",
    failedToLoad: "Notification settings are unavailable.",
    failedToSave: "The notification setting could not be saved.",
  },
  zh: {
    title: "通知",
    description: "北辰 Pi 不在最前面时，用 Windows 通知提醒你。",
    finished: "会话完成时",
    waiting: "会话需要你时",
    failed: "会话失败时",
    loading: "正在读取通知设置…",
    failedToLoad: "通知设置不可用。",
    failedToSave: "通知设置未能保存。",
  },
} as const;

export function notificationSettingsCopy(locale: Locale) { return copy[locale]; }

const KINDS: Kind[] = ["finished", "waiting", "failed"];

/**
 * Settings → General → Notifications: one switch row per background event that raises an OS notification. The rows
 * are the group's children (the page wraps them in a SettingSection); the first carries the catalog id so search and
 * the old links land on it.
 */
export function WorkbenchNotificationSettings({ locale, id }: { locale: Locale; id: string }) {
  const api = window.beichen.notifications;
  const text = copy[locale];
  const [prefs, setPrefs] = useState<Prefs>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState<Kind>();
  useEffect(() => {
    if (!api) return;
    let live = true;
    api.get().then((value) => { if (live) setPrefs(value); }, () => { if (live) setError(text.failedToLoad); });
    return () => { live = false; };
  }, [api, text.failedToLoad]);
  if (!api) return null;
  const change = async (kind: Kind, value: boolean) => {
    setSaving(kind);
    setError("");
    try {
      setPrefs(await api.set({ [kind]: value }));
    } catch {
      setError(text.failedToSave);
    } finally {
      setSaving(undefined);
    }
  };
  if (!prefs) {
    return <SettingRow id={id} locale={locale} label={text.title} description="" aside={error ? <span role="alert" className="wb-setting-error">{error}</span> : <span role="status">{text.loading}</span>} />;
  }
  return <>
    {KINDS.map((kind, index) => (
      <SettingRow key={kind} id={index === 0 ? id : `${id}.${kind}`} locale={locale} label={text[kind]} description=""
        aside={index === KINDS.length - 1 && error ? <span role="alert" className="wb-setting-error">{error}</span> : undefined}>
        <Switch checked={prefs[kind]} disabled={saving !== undefined} onChange={(value) => void change(kind, value)} />
      </SettingRow>
    ))}
  </>;
}
