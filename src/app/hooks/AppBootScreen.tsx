import { BrandMark } from "../../shell/BrandMark";
import { isTerminalBackendStatus } from "../../uiUtils";
import type { Locale, VisualTheme } from "../../types";

export function AppBootScreen({
  theme,
  locale,
  appearance,
  backendStatus,
  bootSlow,
}: {
  theme: VisualTheme;
  locale: Locale;
  appearance: Record<string, any>;
  backendStatus: { state: string; message?: string };
  bootSlow: boolean;
}) {
  const failed = isTerminalBackendStatus(backendStatus.state);
  const bootCopy = locale === "zh"
    ? { starting: "正在启动…", slow: "仍在启动，比平时慢一些。", failed: "启动失败", failedHint: "北辰 Pi 没能启动。请重试；如果问题还在，复制诊断信息再反馈。", details: "详细信息", retry: "重试", copy: "复制诊断信息" }
    : { starting: "Starting…", slow: "Still starting. This is taking longer than usual.", failed: "Could not start", failedHint: "北辰 Pi could not start. Try again, and copy the diagnostics if it keeps happening.", details: "Details", retry: "Retry", copy: "Copy diagnostics" };
  return (
    <div className={`app-shell workbench-shell theme-${theme} locale-${locale}`} {...appearance}
      data-workbench-tone={appearance["data-theme-dark"] === "true" ? "charcoal" : "parchment"}>
      <div className="shell-boot boot-screen" role="status" aria-live="polite">
        <div className="shell-boot-drag" aria-hidden="true" />
        <BrandMark size={40} />
        <h1>{failed ? bootCopy.failed : "北辰 Pi"}</h1>
        <p>{failed ? bootCopy.failedHint : bootSlow ? bootCopy.slow : bootCopy.starting}</p>
        {failed && backendStatus.message ? <details className="shell-boot-details"><summary>{bootCopy.details}</summary><pre>{backendStatus.message}</pre></details> : null}
        {failed || bootSlow ? <div className="shell-boot-actions">
          <button type="button" className="wb-btn wb-btn--primary" onClick={() => window.location.reload()}>{bootCopy.retry}</button>
          <button type="button" className="wb-btn" onClick={() => void navigator.clipboard.writeText(`北辰 Pi\n${navigator.userAgent}\n${backendStatus.state}: ${backendStatus.message ?? ""}`)}>{bootCopy.copy}</button>
        </div> : null}
      </div>
    </div>
  );
}
