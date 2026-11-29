import { lazy, Suspense } from "react";
import { pluginApi, usePluginSnapshot } from "../../plugins/usePlugins.ts";
import { ChevronRight, Command, FolderOpen, Puzzle, Sparkles } from "lucide-react";
import { SettingBlock, SettingRow, SettingSection, Switch } from "../controls/index.ts";
import type { SettingsPageProps } from "../pageTypes.ts";

// The plugin manager is owned by Customize (src/plugins/PluginManager.tsx); Settings shows it only when the shell has
// no Customize page to link to.
const PluginManager = lazy(() => import("../../plugins/PluginManager.tsx"));

export default function PluginsPage(props: SettingsPageProps) {
  const { locale } = props;
  const zh = locale === "zh";
  const api = pluginApi();
  const snapshot = usePluginSnapshot();
  return (
    <>
      {api ? (
        <SettingSection title={zh ? "安全" : "Safety"}>
          <SettingRow id="plugins.restricted" locale={locale}>
            <Switch checked={snapshot.restricted} onChange={(restricted) => void api.setRestricted(restricted)} />
          </SettingRow>
        </SettingSection>
      ) : null}
      <SettingSection title={zh ? "插件" : "Plugins"}>
        <SettingBlock id="plugins.manager">
          <Suspense fallback={<p className="wb-setting-empty" role="status">{zh ? "正在读取…" : "Loading…"}</p>}>
            <PluginManager locale={locale} />
          </Suspense>
        </SettingBlock>
      </SettingSection>
      <SettingSection title={zh ? "斜杠命令和技能" : "Slash commands and skills"}>
        <SettingBlock id="plugins.commands">
          <div className="wb-command-list">
            <button type="button" className="wb-button" onClick={props.onOpenPluginRoot}>
              <FolderOpen size={14} strokeWidth={1.75} aria-hidden="true" />{zh ? "打开代理文件夹" : "Open the agent folder"}
            </button>
            {props.commands.map((command) => (
              <button key={`${command.source}:${command.name}`} type="button" className="wb-command-row" onClick={() => props.onInsertCommand(command)}>
                {command.source === "skill" ? <Sparkles size={14} aria-hidden="true" /> : command.source === "extension" ? <Puzzle size={14} aria-hidden="true" /> : <Command size={14} aria-hidden="true" />}
                <span><strong>/{command.name}</strong><small>{command.description || command.path || command.source}</small></span>
                <ChevronRight size={14} aria-hidden="true" />
              </button>
            ))}
            {props.commands.length ? null : <p className="wb-setting-empty">{zh ? "还没有加载命令。" : "No commands are loaded yet."}</p>}
          </div>
        </SettingBlock>
      </SettingSection>
    </>
  );
}
