import { useId, useMemo, useRef, useState } from "react";
import { ClipboardCheck, FileWarning, ShieldAlert } from "lucide-react";
import type { ExtensionDialog, Locale } from "./types";
import type { WorkbenchEffectiveRules, WorkbenchPermissionMode, WorkbenchPermissionStatus } from "./permissionTypes";
import { describePermissionError, parseApprovalRequest, permissionCopy } from "./permissionCopy";
import { shellReasonText } from "./shellReasons";
import { WorkbenchPermissionPicker } from "./WorkbenchPermissionPicker";

export function WorkbenchPermissions({ status, locale, busy, onMode, loadRules }: {
  status: WorkbenchPermissionStatus;
  locale: Locale;
  busy: boolean;
  onMode: (mode: WorkbenchPermissionMode) => void;
  loadRules?: () => Promise<WorkbenchEffectiveRules>;
}) {
  const text = permissionCopy[locale];
  const hintId = useId();
  const enabled = status.shell.available;
  const details = [text.modeHint[status.mode], status.managedWorktree ? text.managed : null,
    enabled ? text.shell : text.unavailable, shellReasonText(status.shell.reason, locale)].filter(Boolean).join(" · ");
  const describedBy = [hintId, !enabled ? "wb-shell-restriction" : null].filter(Boolean).join(" ");
  return (
    <div className="wb-permission-control" title={details} data-native-shell={enabled ? "available" : "unavailable"} data-mode={status.mode}>
      {/* Bypass is listed only once unlocked in Settings → Safety; the main process refuses it otherwise. */}
      <WorkbenchPermissionPicker status={status} locale={locale} busy={busy} describedBy={describedBy} onMode={onMode} loadRules={loadRules} />
      <span id={hintId} className="wb-permission-hint">{text.modeHint[status.mode]}</span>
    </div>
  );
}

export function WorkbenchShellRestriction({ status, locale, busy = false, onMode, quietShell = false }: {
  status: WorkbenchPermissionStatus;
  locale: Locale;
  busy?: boolean;
  onMode?: (mode: WorkbenchPermissionMode) => void;
  /** Round 4: the unavailable-shell reason moves to the title-bar badge; keep it only as the picker's description. */
  quietShell?: boolean;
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
  return <p className={`wb-shell-restriction${quietShell ? " wb-visually-hidden" : ""}`} id="wb-shell-restriction">
    <ShieldAlert size={12} aria-hidden="true" />{shellReasonText(status.shell.reason, locale) || text.unavailable}
  </p>;
}

