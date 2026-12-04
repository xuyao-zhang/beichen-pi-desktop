import type { Locale } from "../types.ts";

export interface MemoryPanelProps {
  locale: Locale;
  cwd?: string;
  placement?: "customize" | "inspector";
}

export default function MemoryPanel({ locale }: MemoryPanelProps) {
  return (
    <div className="wb-pane-scroll" data-memory-panel="">
      <p className="wb-empty" role="status">
        {locale === "zh" ? "记忆图谱尚未启用。" : "Memory graph is not active yet."}
      </p>
    </div>
  );
}
