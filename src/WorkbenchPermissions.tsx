import { useId, useMemo, useRef, useState } from "react";
import { ClipboardCheck, FileWarning, Shield, ShieldAlert } from "lucide-react";
import type { ExtensionDialog, Locale } from "./types";
import type { WorkbenchPermissionMode, WorkbenchPermissionStatus } from "./permissionTypes";
import { PERMISSION_MODES, parseApprovalRequest, permissionCopy } from "./permissionCopy";
import { shellReasonText } from "./shellReasons";

export function WorkbenchPermissions({ status, locale, busy, onMode }: {
  status: WorkbenchPermissionStatus;
  locale: Locale;
  busy: boolean;
  onMode: (mode: WorkbenchPermissionMode) => void;
}) {
  const text = permissionCopy[locale];
  const hintId = useId();
  const enabled = status.shell.available;
  const details = [text.modeHint[status.mode], status.managedWorktree ? text.managed : null,
    enabled ? text.shell : text.unavailable, shellReasonText(status.shell.reason, locale)].filter(Boolean).join(" · ");
  const describedBy = [hintId, !enabled ? "wb-shell-restriction" : null].filter(Boolean).join(" ");
  return (
    <div className="wb-permission-control" title={details} data-native-shell={enabled ? "available" : "unavailable"} data-mode={status.mode}>
      {enabled ? <Shield size={14} aria-hidden="true" /> : <ShieldAlert size={14} aria-hidden="true" />}
      <select aria-label={text.permissions} aria-describedby={describedBy}
        value={status.mode} disabled={busy} onChange={(event) => onMode(event.currentTarget.value as WorkbenchPermissionMode)}>
        {/* Bypass is listed only once unlocked in Settings → Safety; the main process refuses it otherwise. */}
        {PERMISSION_MODES.filter((mode) => mode !== "bypass" || status.bypassUnlocked || status.mode === "bypass")
          .map((mode) => <option key={mode} value={mode} title={text.modeHint[mode]}>{text[mode]}</option>)}
      </select>
      <span id={hintId} className="wb-permission-hint">{text.modeHint[status.mode]}</span>
    </div>
  );
}

export function WorkbenchShellRestriction({ status, locale, busy = false, onMode }: {
  status: WorkbenchPermissionStatus;
  locale: Locale;
  busy?: boolean;
  onMode?: (mode: WorkbenchPermissionMode) => void;
}) {
  const text = permissionCopy[locale];
  // Plan mode keeps the agent read-only until the person approves the plan;
  // approving switches the same session to an editing mode.
  if (status.mode === "plan" && onMode) {
    return <div className="wb-plan-gate" id="wb-shell-restriction" role="note">
      <ClipboardCheck size={13} aria-hidden="true" />
      <span>{text.planNotice}</span>
      <div className="wb-plan-gate-actions">
        <button type="button" disabled={busy} onClick={() => onMode("manual")}>{text.approveStepwise}</button>
        <button type="button" className="wb-plan-approve" disabled={busy} onClick={() => onMode("accept-edits")}>{text.approvePlan}</button>
      </div>
    </div>;
  }
  // Bypass keeps a persistent warning with a one-step way back.
  if (status.mode === "bypass") {
    return <div className="wb-bypass-banner" id="wb-shell-restriction" role="note">
      <ShieldAlert size={13} aria-hidden="true" />
      <span>{text.bypassBanner}</span>
      {onMode ? <button type="button" disabled={busy} onClick={() => onMode("manual")}>{text.bypassLeave}</button> : null}
    </div>;
  }
  if (status.shell.available) return null;
  return <p className="wb-shell-restriction" id="wb-shell-restriction">
    <ShieldAlert size={12} aria-hidden="true" />{shellReasonText(status.shell.reason, locale) || text.unavailable}
  </p>;
}

export function WorkbenchApprovalDock({ dialog, locale, mode, onRespond }: {
  dialog: ExtensionDialog;
  locale: Locale;
  mode?: WorkbenchPermissionMode;
  onRespond: (response: { confirmed: boolean }) => Promise<void>;
}) {
  const text = permissionCopy[locale];
  const titleId = useId();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const submitting = useRef(false);
  const request = useMemo(() => parseApprovalRequest(dialog.title, dialog.message, locale), [dialog.title, dialog.message, locale]);
  const respond = async (confirmed: boolean) => {
    if (submitting.current) return;
    submitting.current = true;
    setPending(true);
    setFailed(false);
    try {
      await onRespond({ confirmed });
    } catch {
      setFailed(true);
    } finally {
      submitting.current = false;
      setPending(false);
    }
  };
  return (
    <section className="wb-approval-dock" role="group" aria-labelledby={titleId} aria-busy={pending}
      data-tool={request.tool || undefined} data-sensitive={request.sensitive.length ? "true" : undefined}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        void respond(false);
      }}>
      <ShieldAlert size={17} aria-hidden="true" />
      <div className="wb-approval-body">
        <strong id={titleId}>{request.label}</strong>
        {mode ? <span className="wb-approval-mode">{text[mode]}</span> : null}
        <span className="wb-visually-hidden" aria-live="polite">{`${text.announce} ${request.label}`}</span>
        {request.summary ? <pre>{request.summary}</pre> : null}
        {request.sensitive.length ? <ul className="wb-approval-sensitive" aria-label={text.sensitive}>
          {request.sensitive.map((item) => <li key={item.path}>
            <FileWarning size={12} aria-hidden="true" /><code>{item.path}</code><span>{item.label}</span>
          </li>)}
        </ul> : null}
        {failed ? <p className="wb-approval-error" role="alert">{text.retry}</p> : null}
      </div>
      <div className="wb-review-actions">
        <button type="button" disabled={pending} title={text.shortcut} onClick={() => void respond(false)}>{text.deny}</button>
        <button type="button" className="wb-approval-allow" disabled={pending} onClick={() => void respond(true)}>{text.approve}</button>
      </div>
    </section>
  );
}
