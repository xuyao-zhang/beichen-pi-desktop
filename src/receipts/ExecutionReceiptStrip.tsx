import { useState } from "react";
import type { Locale } from "../types";
import { receiptsCopy } from "./receiptsCopy";
import "./receipts.css";

export interface ReceiptFileDigest {
  path: string;
  action?: string;
  beforeSha256?: string | null;
  afterSha256?: string | null;
  matchMode?: string;
}

export interface ReceiptCommandEntry {
  command: string;
  exitCode: number | null;
}

export interface ReceiptRepairEntry {
  kind: string;
  toolName?: string;
  stages?: string[];
  detail?: string;
}

export interface SpecGuardFinding {
  id: string;
  severity: "warn" | "fail";
  rule: string;
  file: string;
  line?: number;
  summaryZh?: string;
  summaryEn?: string;
}

export interface ExecutionReceiptRecord {
  id?: string;
  seq?: number;
  shortHash?: string;
  receiptHash?: string;
  prevHash?: string;
  chainValid?: boolean;
  origin?: { kind?: "local" | "cloud"; provider?: string; modelId?: string; baseUrl?: string };
  status?: "completed" | "ok" | "success" | "failed" | "error" | "aborted" | "stopped" | string;
  error?: string | null;
  kvStabilityPct?: number | null;
  files?: ReceiptFileDigest[];
  commands?: ReceiptCommandEntry[];
  repairs?: ReceiptRepairEntry[];
  specGuard?: {
    status?: "pass" | "warn" | "fail";
    findings?: SpecGuardFinding[];
    summary?: { total?: number; failCount?: number; warnCount?: number };
  };
}

export interface ExecutionReceiptStripProps {
  locale: Locale;
  receipt?: ExecutionReceiptRecord | Record<string, unknown> | null;
}

function shortSha(value?: string | null): string {
  if (!value) return "—";
  return value.slice(0, 8);
}

function isLocalOrigin(origin?: ExecutionReceiptRecord["origin"]): boolean {
  if (!origin) return false;
  if (origin.kind === "local") return true;
  if (typeof origin.baseUrl === "string" && origin.baseUrl.trim()) {
    try {
      const host = new URL(origin.baseUrl).hostname.toLowerCase();
      if (host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]" || host === "0.0.0.0") {
        return true;
      }
    } catch {
      if (/(?:127\.0\.0\.1|localhost|\[::1\])/i.test(origin.baseUrl)) return true;
    }
  }
  const provider = String(origin.provider || "").toLowerCase();
  return /^(ollama|lm[-_ ]?studio|vllm|llama\.?cpp|sglang|local)/i.test(provider);
}

export function resolveReceiptStatus(
  data: ExecutionReceiptRecord,
  copy: ReturnType<typeof receiptsCopy>,
): { tone: "pass" | "warn" | "fail"; text: string } {
  const rawStatus = typeof data.status === "string" ? data.status.toLowerCase() : "";
  if (rawStatus === "failed" || rawStatus === "error" || (typeof data.error === "string" && data.error.trim().length > 0)) {
    return { tone: "fail", text: copy.turnFailed };
  }
  if (rawStatus === "aborted" || rawStatus === "stopped" || rawStatus === "cancelled" || rawStatus === "canceled") {
    return { tone: "warn", text: copy.turnAborted };
  }
  const findings = Array.isArray(data.specGuard?.findings) ? data.specGuard.findings : [];
  const specStatus = data.specGuard?.status === "fail" ? "fail" : data.specGuard?.status === "warn" ? "warn" : "pass";
  if (specStatus === "fail") {
    return { tone: "fail", text: copy.specFail(data.specGuard?.summary?.failCount ?? findings.length) };
  }
  if (specStatus === "warn") {
    return { tone: "warn", text: copy.specWarn(data.specGuard?.summary?.warnCount ?? findings.length) };
  }
  return { tone: "pass", text: copy.specPass };
}

export function ExecutionReceiptStrip({ locale, receipt }: ExecutionReceiptStripProps) {
  const [expanded, setExpanded] = useState(false);
  if (!receipt || typeof receipt !== "object") return null;

  const data = receipt as ExecutionReceiptRecord;
  const copy = receiptsCopy(locale);
  const { tone: displayStatus, text: statusText } = resolveReceiptStatus(data, copy);
  const findings = Array.isArray(data.specGuard?.findings) ? data.specGuard.findings : [];
  const files = Array.isArray(data.files) ? data.files : [];
  const commands = Array.isArray(data.commands) ? data.commands : [];
  const repairs = Array.isArray(data.repairs) ? data.repairs : [];
  const isLocal = isLocalOrigin(data.origin);
  const hashLabel = data.shortHash || (typeof data.receiptHash === "string" ? data.receiptHash.slice(0, 8) : "");

  const metaParts: string[] = [];
  if (typeof data.kvStabilityPct === "number") metaParts.push(copy.kvLabel(data.kvStabilityPct));
  if (files.length > 0) metaParts.push(copy.filesCount(files.length));
  if (commands.length > 0) metaParts.push(copy.commandsCount(commands.length));
  if (repairs.length > 0) metaParts.push(copy.repairsCount(repairs.length));

  return (
    <aside className="wb-receipt-strip" aria-label={copy.regionLabel} data-receipt-status={displayStatus} data-receipt-origin={isLocal ? "local" : "cloud"}>
      <button
        type="button"
        className="wb-receipt-summary"
        aria-expanded={expanded}
        aria-label={expanded ? copy.collapse : copy.expand}
        onClick={() => setExpanded((current) => !current)}
      >
        <span className="wb-receipt-dot" data-status={displayStatus} aria-hidden="true" />
        <span className="wb-receipt-origin">{isLocal ? copy.originLocal : copy.originCloud}</span>
        <span className="wb-receipt-status" data-status={displayStatus}>{statusText}</span>
        {metaParts.length > 0 ? <span className="wb-receipt-meta">{metaParts.join(" · ")}</span> : null}
        {hashLabel ? <span className="wb-receipt-hash">#{hashLabel}</span> : null}
      </button>

      {expanded ? (
        <div className="wb-receipt-details">
          {findings.length > 0 ? (
            <section className="wb-receipt-section">
              <h4 className="wb-receipt-heading">{copy.specHeading}</h4>
              <ul className="wb-receipt-list">
                {findings.map((finding) => (
                  <li key={finding.id} className="wb-receipt-finding" data-severity={finding.severity}>
                    {locale === "zh" ? (finding.summaryZh || finding.rule) : (finding.summaryEn || finding.rule)}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {files.length > 0 ? (
            <section className="wb-receipt-section">
              <h4 className="wb-receipt-heading">{copy.filesHeading}</h4>
              <ul className="wb-receipt-list">
                {files.map((file) => (
                  <li key={file.path} className="wb-receipt-item">
                    <span>{file.path}</span>
                    {file.matchMode && file.matchMode !== "exact" ? <span className="wb-receipt-mono">[{file.matchMode}]</span> : null}
                    <span className="wb-receipt-mono">
                      {copy.beforeLabel}:{shortSha(file.beforeSha256)} → {copy.afterLabel}:{shortSha(file.afterSha256)}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {commands.length > 0 ? (
            <section className="wb-receipt-section">
              <h4 className="wb-receipt-heading">{copy.commandsHeading}</h4>
              <ul className="wb-receipt-list">
                {commands.map((cmd, index) => (
                  <li key={`${cmd.command}-${index}`} className="wb-receipt-item">
                    <span className="wb-receipt-mono">{cmd.command}</span>
                    <span className="wb-receipt-meta">{copy.exitCode(cmd.exitCode)}</span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {repairs.length > 0 ? (
            <section className="wb-receipt-section">
              <h4 className="wb-receipt-heading">{copy.repairsHeading}</h4>
              <ul className="wb-receipt-list">
                {repairs.map((repair, index) => (
                  <li key={`${repair.kind}-${index}`} className="wb-receipt-item">
                    <span>{repair.kind}</span>
                    {repair.toolName ? <span className="wb-receipt-mono">{repair.toolName}</span> : null}
                    {repair.detail ? <span className="wb-receipt-meta">{repair.detail}</span> : null}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {data.receiptHash ? (
            <section className="wb-receipt-section">
              <h4 className="wb-receipt-heading">{copy.hashHeading}</h4>
              <div className="wb-receipt-item">
                <span className="wb-receipt-mono">{data.receiptHash.slice(0, 16)}</span>
                <span className="wb-receipt-meta">
                  {data.chainValid === false ? copy.chainBroken : copy.chainVerified}
                </span>
              </div>
            </section>
          ) : null}
        </div>
      ) : null}
    </aside>
  );
}

export default ExecutionReceiptStrip;
