import { useEffect, useId, useState } from "react";
import type { Locale } from "./types";
import "./workbenchNotificationSettings.css";

type Prefs = { finished: boolean; waiting: boolean; failed: boolean };
type Kind = keyof Prefs;

const copy = {
  en: {
    title: "Notifications",
    description: "Notify me when a session in a background window needs me.",
    finished: "A session finishes",
    waiting: "A session waits for an approval or answer",
    failed: "A session fails",
    loading: "Loading notification settings…",
    failedToLoad: "Notification settings are unavailable.",
    failedToSave: "The notification setting could not be saved.",
  },
  zh: {
    title: "通知",
    description: "后台窗口中的会话需要我时发送系统通知。",
    finished: "会话完成",
    waiting: "会话等待批准或回答",
    failed: "会话失败",
    loading: "正在读取通知设置…",
    failedToLoad: "通知设置不可用。",
    failedToSave: "通知设置未能保存。",
  },
} as const;

export function notificationSettingsCopy(locale: Locale) { return copy[locale]; }

const KINDS: Kind[] = ["finished", "waiting", "failed"];

/** Settings → General: which background session events raise an OS notification. */
export function WorkbenchNotificationSettings({ locale }: { locale: Locale }) {
  const api = window.beichen.notifications;
  const text = copy[locale];
  const heading = useId();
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
  return <div className="setting-row wb-notification-settings" role="group" aria-labelledby={heading}>
    <div><strong id={heading}>{text.title}</strong><span>{text.description}</span></div>
    <div className="wb-notification-options">
      {prefs ? KINDS.map((kind) => <label key={kind}>
        <input type="checkbox" checked={prefs[kind]} disabled={saving !== undefined}
          onChange={(event) => void change(kind, event.currentTarget.checked)} />
        <span>{text[kind]}</span>
      </label>) : !error ? <small role="status">{text.loading}</small> : null}
      {error ? <small role="alert" className="wb-error">{error}</small> : null}
    </div>
  </div>;
}
