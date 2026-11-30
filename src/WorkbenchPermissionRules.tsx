import { useEffect, useId, useState } from "react";
import { PaneSelect } from "./design/MenuSelect";
import { Trash2 } from "lucide-react";
import type { Locale } from "./types";
import type { PermissionRuleEffect, PermissionRules, SafetyApi, SafetyStatus } from "./safetyTypes";

const EFFECTS: PermissionRuleEffect[] = ["deny", "ask", "allow"];

export const permissionRulesCopy = {
  en: {
    title: "Permission rules",
    intro: "Rules apply in every folder and every mode. Deny refuses a matching action, even in Bypass; Ask always asks; " +
      "Allow lets a matching action run without asking where the mode would ask, except for protected files and Plan.",
    syntax: "Read(glob) · Edit(glob) · PowerShell(command or prefix*) · WebFetch(domain:host) · WebSearch · MCP(tool)",
    effects: { deny: "Deny", ask: "Ask", allow: "Allow" } as Record<PermissionRuleEffect, string>,
    empty: "No rules", effectLabel: "Effect", ruleLabel: "Rule", placeholder: "Edit(src/**)", add: "Add rule",
    remove: (rule: string) => `Remove ${rule}`, saved: "Rules saved. Running agents use them from their next action.",
    invalid: "That rule is not valid. Use one of the forms above, with a workspace-relative path.",
    failed: "The rules could not be saved.", duplicate: "That rule is already listed.",
  },
  zh: {
    title: "权限规则",
    intro: "规则在所有文件夹和所有模式下生效。拒绝：匹配的操作一律拒绝，跳过逐项审批时也是；询问：始终询问；" +
      "允许：模式本会询问时直接执行匹配的操作，但受保护文件和规划模式除外。",
    syntax: "Read(路径通配) · Edit(路径通配) · PowerShell(命令或前缀*) · WebFetch(domain:主机) · WebSearch · MCP(工具)",
    effects: { deny: "拒绝", ask: "询问", allow: "允许" } as Record<PermissionRuleEffect, string>,
    empty: "没有规则", effectLabel: "效果", ruleLabel: "规则", placeholder: "Edit(src/**)", add: "添加规则",
    remove: (rule: string) => `删除 ${rule}`, saved: "规则已保存。运行中的 Agent 从下一次操作起使用新规则。",
    invalid: "规则无效。请使用上面的写法，路径相对于工作区。",
    failed: "无法保存规则。", duplicate: "这条规则已经存在。",
  },
};

/** Settings → Permissions & safety → Permission rules. */
export function WorkbenchPermissionRules({ api, locale, status, onStatus }: {
  api: SafetyApi;
  locale: Locale;
  status: SafetyStatus;
  onStatus: (status: SafetyStatus) => void;
}) {
  const text = permissionRulesCopy[locale];
  const titleId = useId();
  const effectId = useId();
  const ruleId = useId();
  const hintId = useId();
  const [effect, setEffect] = useState<PermissionRuleEffect>("deny");
  const [rule, setRule] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const rules: PermissionRules = status.permissionRules ?? { deny: [], ask: [], allow: [] };
  useEffect(() => { setMessage(null); }, [locale]);
  if (!api.setPermissionRules) return null;

  const save = async (next: PermissionRules) => {
    setBusy(true);
    setMessage(null);
    try {
      onStatus(await api.setPermissionRules!(next));
      setMessage({ kind: "ok", text: text.saved });
      return true;
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      setMessage({ kind: "error", text: /permission_rule_invalid/.test(code) ? text.invalid : text.failed });
      return false;
    } finally {
      setBusy(false);
    }
  };
  const add = async () => {
    const value = rule.trim();
    if (!value) return;
    if (rules[effect].includes(value)) { setMessage({ kind: "error", text: text.duplicate }); return; }
    if (await save({ ...rules, [effect]: [...rules[effect], value] })) setRule("");
  };

  return (
    <section className="wb-safety-card wb-permission-rules" aria-labelledby={titleId}>
      <header><strong id={titleId}>{text.title}</strong></header>
      <p>{text.intro}</p>
      {EFFECTS.map((group) => (
        <div key={group} className="wb-permission-rule-group" data-effect={group}>
          <h4>{text.effects[group]}</h4>
          {rules[group].length ? (
            <ul aria-label={text.effects[group]}>
              {rules[group].map((item) => (
                <li key={item}>
                  <code>{item}</code>
                  <button className="wb-icon-btn" type="button" disabled={busy} aria-label={text.remove(item)} title={text.remove(item)}
                    onClick={() => void save({ ...rules, [group]: rules[group].filter((entry) => entry !== item) })}>
                    <Trash2 size={13} aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          ) : <p className="wb-permission-rule-empty">{text.empty}</p>}
        </div>
      ))}
      <form className="wb-permission-rule-form" onSubmit={(event) => { event.preventDefault(); void add(); }}>
        <label htmlFor={effectId}>{text.effectLabel}</label>
        <PaneSelect id={effectId} label={text.effectLabel} value={effect} disabled={busy} onChange={(next) => setEffect(next as PermissionRuleEffect)}>
          {EFFECTS.map((group) => <option key={group} value={group}>{text.effects[group]}</option>)}
        </PaneSelect>
        <label htmlFor={ruleId}>{text.ruleLabel}</label>
        <input id={ruleId} value={rule} disabled={busy} placeholder={text.placeholder} aria-describedby={hintId} spellCheck={false}
          autoComplete="off" onChange={(event) => setRule(event.currentTarget.value)} />
        <button className="wb-btn wb-btn--primary" type="submit" disabled={busy || !rule.trim()}>{text.add}</button>
      </form>
      <small id={hintId} className="wb-permission-rule-syntax">{text.syntax}</small>
      {message ? <p className={message.kind === "error" ? "wb-safety-error" : "wb-safety-note"} role={message.kind === "error" ? "alert" : "status"}>
        {message.text}</p> : null}
    </section>
  );
}
