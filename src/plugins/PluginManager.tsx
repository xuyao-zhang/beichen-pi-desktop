import type { Locale } from "../types";

// Placeholder so the Settings center builds; executor E3 owns the real plugin manager in this file.
export default function PluginManager(props: { locale: Locale }) {
  return <p className="wb-setting-empty">{props.locale === "zh" ? "插件管理器将在这里显示。" : "The plugin manager appears here."}</p>;
}
