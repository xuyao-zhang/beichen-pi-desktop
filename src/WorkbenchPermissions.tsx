import { useRef, useState } from "react";
import { Shield, ShieldAlert } from "lucide-react";
import type { ExtensionDialog, Locale } from "./types";
import type { WorkbenchPermissionMode, WorkbenchPermissionStatus } from "./permissionTypes";
import { shellReasonText } from "./shellReasons";

const MODES: WorkbenchPermissionMode[] = ["manual", "accept-edits", "plan", "auto", "bypass"];
const labels = {
  en: {
    permissions: "Permissions", manual: "Manual", "accept-edits": "Accept Edits", plan: "Plan", auto: "Auto", bypass: "Bypass Permissions",
    shell: "Native PowerShell", unavailable: "Native PowerShell unavailable", managed: "Managed checkout",
    approve: "Allow once", deny: "Deny", request: "Approval requested",
  },
  zh: {
    permissions: "权限", manual: "手动审批", "accept-edits": "接受编辑", plan: "规划", auto: "自动", bypass: "跳过逐项审批",
    shell: "原生 PowerShell", unavailable: "原生 PowerShell 不可用", managed: "受管理的工作树",
    approve: "仅允许一次", deny: "拒绝", request: "等待审批",
  },
};

export function WorkbenchPermissions({ status, locale, busy, onMode }: {
  status: WorkbenchPermissionStatus;
  locale: Locale;
  busy: boolean;
  onMode: (mode: WorkbenchPermissionMode) => void;
}) {
  const text = labels[locale];
  const enabled = status.shell.available;
  const details = [status.managedWorktree ? text.managed : null, enabled ? text.shell : text.unavailable, shellReasonText(status.shell.reason, locale)]
    .filter(Boolean).join(" · ");
  return (
    <div className="wb-permission-control" title={details} data-native-shell={enabled ? "available" : "unavailable"}>
      {enabled ? <Shield size={14} aria-hidden="true" /> : <ShieldAlert size={14} aria-hidden="true" />}
      <select aria-label={text.permissions} aria-describedby={!enabled ? "wb-shell-restriction" : undefined}
        value={status.mode} disabled={busy} onChange={(event) => onMode(event.currentTarget.value as WorkbenchPermissionMode)}>
        {MODES.map((mode) => <option key={mode} value={mode}>{text[mode]}</option>)}
      </select>
    </div>
  );
}

export function WorkbenchShellRestriction({ status, locale }: { status: WorkbenchPermissionStatus; locale: Locale }) {
  if (status.shell.available) return null;
  return <p className="wb-shell-restriction" id="wb-shell-restriction">
    <ShieldAlert size={12} aria-hidden="true" />{shellReasonText(status.shell.reason, locale) || labels[locale].unavailable}
  </p>;
}

export function WorkbenchApprovalDock({ dialog, locale, onRespond }: {
  dialog: ExtensionDialog;
  locale: Locale;
  onRespond: (response: { confirmed: boolean }) => Promise<void>;
}) {
  const text = labels[locale];
  const [pending, setPending] = useState(false);
  const submitting = useRef(false);
  const respond = async (confirmed: boolean) => {
    if (submitting.current) return;
    submitting.current = true;
    setPending(true);
    try {
      await onRespond({ confirmed });
    } finally {
      submitting.current = false;
      setPending(false);
    }
  };
  return (
    <section className="wb-approval-dock" aria-label={dialog.title || text.request} aria-busy={pending}>
      <ShieldAlert size={17} aria-hidden="true" />
      <div>
        <strong>{dialog.title || text.request}</strong>
        {dialog.message ? <pre>{dialog.message}</pre> : null}
      </div>
      <div className="wb-review-actions">
        <button type="button" disabled={pending} onClick={() => void respond(false)}>{text.deny}</button>
        <button type="button" disabled={pending} onClick={() => void respond(true)}>{text.approve}</button>
      </div>
    </section>
  );
}
