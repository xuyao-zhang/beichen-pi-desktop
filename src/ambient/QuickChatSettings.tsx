import { useEffect, useState } from "react";
import { MessageSquarePlus } from "lucide-react";
import { Keycaps } from "../design/Keycaps.tsx";
import { PaneSelect } from "../design/MenuSelect.tsx";
import { SettingRow, SettingSection, Switch } from "../settings/controls/index.ts";
import type { Locale } from "../types.ts";
import { ambientCopy } from "./ambientCopy";
import "./ambient.css";

export interface QuickChatSettingsProps {
  locale: Locale;
}

const HOTKEY_PRESETS = [
  { value: "CommandOrControl+Alt+Space", display: "Ctrl+Alt+Space" },
  { value: "CommandOrControl+Shift+Space", display: "Ctrl+Shift+Space" },
  { value: "Alt+Shift+Space", display: "Alt+Shift+Space" },
  { value: "CommandOrControl+Shift+Q", display: "Ctrl+Shift+Q" },
  { value: "Alt+Shift+Q", display: "Alt+Shift+Q" },
] as const;

function displayChord(accelerator: string): string {
  return accelerator.replace(/^CommandOrControl\+/i, "Ctrl+").replace(/^CmdOrCtrl\+/i, "Ctrl+");
}

export default function QuickChatSettings({ locale }: QuickChatSettingsProps) {
  const api = window.beichen?.ambient;
  const copy = ambientCopy(locale).quickChatSettings;
  const [config, setConfig] = useState<QuickChatConfig | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!api?.quickChatStatus) return;
    let active = true;
    void api.quickChatStatus().then((status) => {
      if (active && status) setConfig(status);
    }).catch(() => undefined);
    return () => { active = false; };
  }, [api]);

  if (!api) return null;

  const update = async (patch: Partial<QuickChatConfig>) => {
    if (!api.configureQuickChat || busy) return;
    setBusy(true);
    try {
      const next = await api.configureQuickChat(patch);
      if (next) setConfig(next);
    } finally {
      setBusy(false);
    }
  };

  const toggleNow = async () => {
    if (!api.toggleQuickChat || busy) return;
    setBusy(true);
    try {
      const result = await api.toggleQuickChat();
      setConfig((prev) => (prev ? { ...prev, open: Boolean(result?.open) } : prev));
    } finally {
      setBusy(false);
    }
  };

  const currentHotkey = config?.hotkey ?? HOTKEY_PRESETS[0].value;
  const statusAside = (() => {
    if (!config) return undefined;
    if (config.error === "hotkey_already_claimed") {
      return <span className="wb-badge wb-badge--wait" role="status">{copy.statusConflict}</span>;
    }
    if (config.error === "invalid_hotkey") {
      return <span className="wb-badge wb-badge--error" role="status">{copy.statusInvalid}</span>;
    }
    if (config.error) {
      return <span className="wb-badge wb-badge--error" role="status">{copy.statusFailed}</span>;
    }
    if (config.enabled && config.registered) {
      return <span className="wb-badge wb-badge--success" role="status">{copy.statusRegistered}</span>;
    }
    return <span className="wb-badge" role="status">{copy.statusDisabled}</span>;
  })();

  return (
    <SettingSection title={copy.sectionTitle} description={copy.sectionDescription} id="general.quickChat">
      <SettingRow
        id="general.quickChat.enabled"
        locale={locale}
        label={copy.enableLabel}
        description={copy.enableDescription}
        aside={statusAside}
      >
        <Switch
          checked={config?.enabled === true}
          disabled={busy || !config}
          onChange={(enabled) => void update({ enabled })}
        />
      </SettingRow>

      <SettingRow
        id="general.quickChat.hotkey"
        locale={locale}
        label={copy.hotkeyLabel}
        description={copy.hotkeyDescription}
      >
        <div className="amb-qc-hotkey-row">
          <Keycaps chord={displayChord(currentHotkey)} />
          <PaneSelect
            className="amb-qc-select"
            label={copy.hotkeyLabel}
            field="quick-chat-hotkey"
            value={currentHotkey}
            disabled={busy || !config}
            onChange={(value) => void update({ hotkey: value })}
          >
            {HOTKEY_PRESETS.map((preset) => (
              <option key={preset.value} value={preset.value}>{preset.display}</option>
            ))}
          </PaneSelect>
        </div>
      </SettingRow>

      <SettingRow
        id="general.quickChat.alwaysOnTop"
        locale={locale}
        label={copy.alwaysOnTopLabel}
        description={copy.alwaysOnTopDescription}
      >
        <Switch
          checked={config?.alwaysOnTop !== false}
          disabled={busy || !config}
          onChange={(alwaysOnTop) => void update({ alwaysOnTop })}
        />
      </SettingRow>

      <SettingRow
        id="general.quickChat.test"
        locale={locale}
        label={copy.testLabel}
        description={copy.testDescription}
      >
        <button
          type="button"
          className="wb-btn"
          disabled={busy}
          data-testid="quick-chat-test-btn"
          onClick={() => void toggleNow()}
        >
          <MessageSquarePlus size={14} strokeWidth={1.75} aria-hidden="true" />
          <span>{config?.open ? copy.hideButton : copy.testButton}</span>
        </button>
      </SettingRow>
    </SettingSection>
  );
}
