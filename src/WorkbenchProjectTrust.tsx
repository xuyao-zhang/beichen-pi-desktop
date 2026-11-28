import { useId, useState } from "react";
import { FileCode2, FileText, ShieldCheck, ShieldQuestion } from "lucide-react";
import type { Locale } from "./types";
import type { ProjectTrustState, ProjectTrustView, WorkbenchRunContextApi } from "./runContextTypes";

export const projectTrustCopy = {
  zh: {
    title: "项目信任", chip: "信任",
    states: { none: "无需信任", undecided: "待决定", trusted: "已信任", untrusted: "未信任" } as Record<ProjectTrustState, string>,
    intro: "北辰始终以关闭项目信任的方式启动 Pi（--no-approve）。此文件夹的 .pi 设置、软件包和扩展从不加载，也不会在本机运行任何命令。",
    noneBody: "此文件夹没有需要信任的 Pi 项目资源。",
    undecidedBody: "此文件夹带有 Pi 项目资源。信任后只会以文本方式加载其技能和提示模板；代码与设置仍不加载。",
    trustedBody: "已信任：此文件夹的技能和提示模板会以文本方式加载。设置、软件包和扩展仍不加载。",
    untrustedBody: "未信任：只使用北辰自带的工具与指令。",
    text: "信任后以文本加载", never: "从不加载或运行",
    trust: "信任技能和提示", keep: "保持不信任", revoke: "撤回决定",
    busy: "正在重新加载 Agent…", failed: "无法更改信任决定。", running: "请先等待当前运行结束。",
    resources: {
      skills: "技能 (.pi/skills)", "agent-skills": "技能 (.agents/skills)", prompts: "提示模板 (.pi/prompts)",
      settings: "Pi 设置：软件包、npmCommand、shellPath", extensions: "Pi 扩展（代码）", themes: "Pi 主题",
      "system-prompt": "系统提示替换 (SYSTEM.md)", "append-system-prompt": "系统提示追加 (APPEND_SYSTEM.md)",
      "claude-settings": "Claude Code 设置与钩子", "mcp-servers": "MCP 服务器定义",
    } as Record<string, string>,
  },
  en: {
    title: "Project trust", chip: "Trust",
    states: { none: "Not needed", undecided: "Undecided", trusted: "Trusted", untrusted: "Not trusted" } as Record<ProjectTrustState, string>,
    intro: "Beichen always starts Pi with project trust off (--no-approve). This folder's .pi settings, packages and extensions are never loaded, and nothing from it runs on this computer.",
    noneBody: "This folder has no Pi project resources that need trust.",
    undecidedBody: "This folder has Pi project resources. Trusting it loads only its skills and prompt templates as text; code and settings stay unloaded.",
    trustedBody: "Trusted: this folder's skills and prompt templates load as text. Settings, packages and extensions still never load.",
    untrustedBody: "Not trusted: only Beichen's own tools and instructions are used.",
    text: "Loaded as text when trusted", never: "Never loaded or run",
    trust: "Trust skills and prompts", keep: "Keep untrusted", revoke: "Revoke decision",
    busy: "Reloading the agent…", failed: "The trust decision could not be changed.", running: "Wait for the current run to finish first.",
    resources: {
      skills: "Skills (.pi/skills)", "agent-skills": "Skills (.agents/skills)", prompts: "Prompt templates (.pi/prompts)",
      settings: "Pi settings: packages, npmCommand, shellPath", extensions: "Pi extensions (code)", themes: "Pi themes",
      "system-prompt": "System prompt replacement (SYSTEM.md)", "append-system-prompt": "System prompt addition (APPEND_SYSTEM.md)",
      "claude-settings": "Claude Code settings and hooks", "mcp-servers": "MCP server definitions",
    } as Record<string, string>,
  },
} as const;

/** The explicit, revocable trust decision for the session folder, in the project inspector. */
export function WorkbenchProjectTrust({ api, trust, locale, onChanged }: {
  api: WorkbenchRunContextApi; trust: ProjectTrustView; locale: Locale; onChanged: () => void;
}) {
  const text = projectTrustCopy[locale];
  const headingId = useId();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const decide = async (decision: "trusted" | "untrusted" | "reset") => {
    if (!api.setTrust) return;
    setBusy(true);
    setFailure(undefined);
    try {
      await api.setTrust({ decision });
      onChanged();
    } catch (reason) {
      setFailure(/run_active/.test(String(reason)) ? text.running : text.failed);
    } finally { setBusy(false); }
  };
  const body = { none: text.noneBody, undecided: text.undecidedBody, trusted: text.trustedBody, untrusted: text.untrustedBody }[trust.state];
  return <section className="wb-project-trust" aria-labelledby={headingId} data-trust={trust.state}>
    <h3 id={headingId}>{trust.state === "trusted" ? <ShieldCheck size={13} aria-hidden="true" /> : <ShieldQuestion size={13} aria-hidden="true" />}
      {text.title} · <span>{text.states[trust.state]}</span></h3>
    <p>{text.intro}</p>
    <p>{body}</p>
    {trust.resources.length ? <ul aria-label={text.title}>
      {trust.resources.map((item) => <li key={item.id} data-effect={item.effect}>
        {item.effect === "text" ? <FileText size={12} aria-hidden="true" /> : <FileCode2 size={12} aria-hidden="true" />}
        <span>{text.resources[item.id] ?? item.path}</span>
        <small>{item.effect === "text" ? text.text : text.never}</small>
      </li>)}
    </ul> : null}
    {failure ? <p role="alert" className="wb-project-trust-error">{failure}</p> : null}
    {busy ? <small role="status">{text.busy}</small> : null}
    {trust.state !== "none" && api.setTrust ? <div className="wb-project-trust-actions">
      {trust.state !== "trusted" ? <button type="button" disabled={busy} onClick={() => void decide("trusted")}>{text.trust}</button> : null}
      {trust.state === "undecided" ? <button type="button" disabled={busy} onClick={() => void decide("untrusted")}>{text.keep}</button> : null}
      {trust.state === "trusted" || trust.state === "untrusted" ?
        <button type="button" disabled={busy} onClick={() => void decide("reset")}>{text.revoke}</button> : null}
    </div> : null}
  </section>;
}
