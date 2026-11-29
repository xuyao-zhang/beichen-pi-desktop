import type { Locale } from "../types";

/** The card above the composer when the agent process stopped: the draft is kept, one button restarts it. */
export default function ConnectionCard({ locale, message, onRestart }: { locale: Locale; message?: string; onRestart: () => void }) {
  const zh = locale === "zh";
  return <div className="shell-connection-card" role="alert">
    <p><strong>{zh ? "智能体已停止，你的草稿还在。" : "The agent stopped. Your draft is kept."}</strong>
      {message ? <details className="wb-disclosure shell-connection-details"><summary>{zh ? "详细信息" : "Details"}</summary><small>{message}</small></details> : null}</p>
    <button type="button" className="wb-btn wb-btn--primary" onClick={onRestart}>{zh ? "重新启动" : "Restart"}</button>
  </div>;
}
