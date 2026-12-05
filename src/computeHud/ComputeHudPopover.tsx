import { useCallback, useEffect, useState } from "react";
import { Check, Cpu, Lock, Radar, RefreshCw, Shield, TriangleAlert, X } from "lucide-react";
import type { ContextReport, Locale } from "../types";
import { computeHudCopy, type PrivacyMode } from "./computeHudCopy";
import "./computeHud.css";

export interface ComputeHudPopoverProps {
  open: boolean;
  locale: Locale;
  onClose: () => void;
}

interface GpuPrimary {
  name?: string;
  usedMb: number;
  totalMb: number;
  freeMb: number;
  usedPct: number;
  utilizationPct?: number;
  temperatureC?: number | null;
}

interface GpuSnapshotView {
  available: boolean;
  primary?: GpuPrimary | null;
  metrics?: {
    prefillTokPerSec?: number;
    decodeTokPerSec?: number;
    ttftMs?: number;
  };
  alerts?: Array<{ kind?: string; severity?: string; hint?: string }>;
}

interface RadarCandidateView {
  id: string;
  engine: string;
  engineLabel?: string;
  baseUrl: string;
  modelId: string;
  modelName?: string;
  loaded?: boolean;
  contextWindow: number;
  quantization?: string;
  cpuSpillover?: boolean;
  silentTruncationRisk?: boolean;
}

interface ContextReportV2 extends ContextReport {
  prefixStabilityPct?: number;
  prefixBrokenAt?: string;
  zone0Tokens?: number;
  zone1Tokens?: number;
  zone2Tokens?: number;
}

const MODES: readonly PrivacyMode[] = ["air-gapped", "hybrid", "cloud"];

export function ComputeHudPopover({ open, locale, onClose }: ComputeHudPopoverProps) {
  const copy = computeHudCopy(locale);
  const api = window.beichen?.localCompute;

  const [mode, setMode] = useState<PrivacyMode>("cloud");
  const [busyMode, setBusyMode] = useState(false);
  const [gpu, setGpu] = useState<GpuSnapshotView | null>(null);
  const [contextReport, setContextReport] = useState<ContextReportV2 | null>(null);
  const [candidates, setCandidates] = useState<RadarCandidateView[]>([]);
  const [scanning, setScanning] = useState(false);
  const [adoptedIds, setAdoptedIds] = useState<Set<string>>(() => new Set());
  const [showEscalation, setShowEscalation] = useState(false);

  const runScan = useCallback(async () => {
    if (!api) return;
    setScanning(true);
    try {
      const list = await api.scanRadar();
      setCandidates((Array.isArray(list) ? list : []) as unknown as RadarCandidateView[]);
    } catch {
      setCandidates([]);
    } finally {
      setScanning(false);
    }
  }, [api]);

  useEffect(() => {
    if (!open || !api) return;
    let active = true;

    void api.getPrivacyMode().then(
      (next) => {
        if (!active) return;
        const resolved: PrivacyMode = next === "air-gapped" || next === "hybrid" || next === "cloud" ? next : "cloud";
        setMode(resolved);
        if (resolved !== "cloud") {
          void api.gpuSnapshot().then(
            (snap) => { if (active && snap) setGpu(snap as unknown as GpuSnapshotView); },
            () => undefined,
          );
          void api.setGpuWatch(true).catch(() => undefined);
        } else {
          setGpu(null);
          void api.setGpuWatch(false).catch(() => undefined);
        }
      },
      () => undefined,
    );
    void runScan();

    const stopGpu = api.onGpuUpdate((snap) => {
      if (active && snap) setGpu(snap as unknown as GpuSnapshotView);
    });
    const stopPrivacy = api.onPrivacyChanged((payload) => {
      if (active && (payload?.mode === "air-gapped" || payload?.mode === "hybrid" || payload?.mode === "cloud")) {
        setMode(payload.mode);
        if (payload.mode === "cloud") {
          setGpu(null);
          void api.setGpuWatch(false).catch(() => undefined);
        } else {
          void api.setGpuWatch(true).catch(() => undefined);
          void api.gpuSnapshot().then(
            (snap) => { if (active && snap) setGpu(snap as unknown as GpuSnapshotView); },
            () => undefined,
          );
        }
      }
    });
    const stopReport = window.beichen?.onContextReport?.((report) => {
      if (active) setContextReport(report as ContextReportV2 | null);
    });

    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);

    return () => {
      active = false;
      window.removeEventListener("keydown", onKey);
      stopGpu?.();
      stopPrivacy?.();
      stopReport?.();
      void api.setGpuWatch(false).catch(() => undefined);
    };
  }, [open, api, onClose, runScan]);

  if (!open) return null;

  const selectMode = async (next: PrivacyMode) => {
    if (!api || busyMode || next === mode) return;
    setBusyMode(true);
    setMode(next);
    if (next === "cloud") {
      setGpu(null);
      void api.setGpuWatch(false).catch(() => undefined);
    } else {
      void api.setGpuWatch(true).catch(() => undefined);
      void api.gpuSnapshot().then(
        (snap) => { if (snap) setGpu(snap as unknown as GpuSnapshotView); },
        () => undefined,
      );
    }
    try {
      const res = await api.setPrivacyMode(next);
      if (res?.mode === "air-gapped" || res?.mode === "hybrid" || res?.mode === "cloud") {
        setMode(res.mode);
      }
    } finally {
      setBusyMode(false);
    }
  };

  const adopt = async (candidate: RadarCandidateView) => {
    if (!api) return;
    try {
      await api.adoptModel(candidate as unknown as Record<string, unknown>);
      setAdoptedIds((prev) => new Set(prev).add(candidate.id));
    } catch {
      // Errors surface via host notification.
    }
  };

  const primaryGpu = gpu?.primary;
  const vramPct = primaryGpu ? Math.max(0, Math.min(100, primaryGpu.usedPct)) : 0;
  const vramClass = vramPct >= 90
    ? "chud-vram-fill chud-vram-fill--critical"
    : vramPct >= 80
      ? "chud-vram-fill chud-vram-fill--warn"
      : "chud-vram-fill";

  const kvPct = typeof contextReport?.prefixStabilityPct === "number" ? `${contextReport.prefixStabilityPct}%` : "—";
  const prefill = gpu?.metrics?.prefillTokPerSec ? `${gpu.metrics.prefillTokPerSec} t/s` : "—";
  const decode = gpu?.metrics?.decodeTokPerSec ? `${gpu.metrics.decodeTokPerSec} t/s` : "—";
  const alerts = gpu?.alerts ?? [];
  const estimatedEscalationTokens = contextReport?.estimatedAfter ?? 2400;
  const estimatedEscalationCost = ((estimatedEscalationTokens / 1_000_000) * 3).toFixed(4);

  return (
    <div className="chud-backdrop" onMouseDown={onClose}>
      <section
        className="chud-popover"
        role="dialog"
        aria-modal="false"
        aria-label={copy.title}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="chud-head">
          <h2 className="chud-title" title={copy.shortcutHint}>
            <Cpu size={15} strokeWidth={1.75} aria-hidden="true" />
            <span>{copy.title}</span>
          </h2>
          <button type="button" className="wb-icon-btn" aria-label={copy.close} title={copy.close} onClick={onClose}>
            <X size={14} aria-hidden="true" />
          </button>
        </div>

        <div className="wb-segmented chud-mode-seg" role="radiogroup" aria-label={copy.title}>
          {MODES.map((item) => (
            <button
              key={item}
              type="button"
              role="radio"
              aria-checked={mode === item}
              className={`wb-segment${mode === item ? " is-selected" : ""}`}
              disabled={busyMode}
              onClick={() => void selectMode(item)}
            >
              {copy.modes[item]}
            </button>
          ))}
        </div>
        <p className="chud-muted">{copy.modeDesc[mode]}</p>

        {mode === "air-gapped" ? (
          <div className="chud-section">
            <span className="chud-label">{copy.airgapLocksTitle}</span>
            <ul className="chud-locks">
              {copy.airgapLocks.map((lockText) => (
                <li key={lockText}>
                  <Lock size={12} aria-hidden="true" />
                  <span>{lockText}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        <div className="chud-section">
          <div className="chud-section-head">
            <span className="chud-label">{copy.vramTitle}</span>
            {mode !== "cloud" && primaryGpu ? (
              <span className="chud-muted">
                {(primaryGpu.usedMb / 1024).toFixed(1)} / {(primaryGpu.totalMb / 1024).toFixed(1)} GB · {copy.vramFree((primaryGpu.freeMb / 1024).toFixed(1))}
              </span>
            ) : null}
          </div>
          {mode === "cloud" ? (
            <p className="chud-muted" data-vram-paused="cloud">{copy.vramPausedCloud}</p>
          ) : primaryGpu ? (
            <>
              <div className="chud-vram-track" role="progressbar" aria-valuenow={vramPct} aria-valuemin={0} aria-valuemax={100}>
                <div className={vramClass} style={{ width: `${vramPct}%` }} />
              </div>
              <p className="chud-muted">
                {primaryGpu.name}
                {typeof primaryGpu.temperatureC === "number" ? ` · ${primaryGpu.temperatureC}°C` : ""}
              </p>
            </>
          ) : (
            <p className="chud-muted">{copy.vramUnavailable}</p>
          )}

          <div className="chud-metrics-grid">
            <div className="chud-metric">
              <span className="chud-metric-value">{kvPct}</span>
              <span className="chud-metric-key">{copy.kvHitLabel}</span>
            </div>
            <div className="chud-metric">
              <span className="chud-metric-value">{prefill}</span>
              <span className="chud-metric-key">{copy.prefillLabel}</span>
            </div>
            <div className="chud-metric">
              <span className="chud-metric-value">{decode}</span>
              <span className="chud-metric-key">{copy.decodeLabel}</span>
            </div>
          </div>
        </div>

        {alerts.length > 0 ? (
          <div className="chud-section">
            <span className="chud-label">{copy.cliffTitle}</span>
            {alerts.map((alert, idx) => (
              <div key={`${alert.kind || "alert"}-${idx}`} className={`chud-alert${alert.severity === "critical" ? " chud-alert--critical" : ""}`}>
                <span><TriangleAlert size={12} aria-hidden="true" /> {alert.hint}</span>
              </div>
            ))}
          </div>
        ) : null}

        <div className="chud-section">
          <div className="chud-section-head">
            <span className="chud-label">
              <Radar size={13} aria-hidden="true" /> {copy.radarTitle}
            </span>
            <button type="button" className="wb-btn wb-btn--sm" disabled={scanning} onClick={() => void runScan()}>
              <RefreshCw size={12} className={scanning ? "spin" : undefined} aria-hidden="true" />
              {scanning ? copy.radarScanning : copy.radarScan}
            </button>
          </div>
          {candidates.length ? (
            <ul className="chud-radar-list">
              {candidates.slice(0, 6).map((item) => {
                const adopted = adoptedIds.has(item.id);
                return (
                  <li key={item.id} className="chud-radar-item">
                    <div className="chud-radar-meta">
                      <span className="chud-radar-name" title={item.modelId}>{item.modelName || item.modelId}</span>
                      <span className="chud-radar-sub">
                        <span>{item.engineLabel || item.engine}</span>
                        <span>{Math.round(item.contextWindow / 1024)}K</span>
                        {item.quantization ? <span>{item.quantization}</span> : null}
                        {item.loaded ? <span className="wb-badge wb-badge--success">{copy.radarLoaded}</span> : null}
                        {item.cpuSpillover ? <span className="wb-badge wb-badge--error">{copy.radarSpillover}</span> : null}
                        {item.silentTruncationRisk ? <span className="wb-badge wb-badge--wait">{copy.radarTruncRisk}</span> : null}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="wb-btn wb-btn--sm"
                      disabled={adopted}
                      onClick={() => void adopt(item)}
                    >
                      {adopted ? <Check size={12} aria-hidden="true" /> : null}
                      {adopted ? copy.radarAdopted : copy.radarAdopt}
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="chud-muted">{copy.radarEmpty}</p>
          )}
        </div>

        <div className="chud-section">
          <div className="chud-section-head">
            <span className="chud-label">
              <Shield size={13} aria-hidden="true" /> {copy.escalationTitle}
            </span>
            {mode !== "air-gapped" ? (
              <button
                type="button"
                className="wb-btn wb-btn--sm"
                onClick={() => setShowEscalation((v) => !v)}
              >
                {showEscalation ? copy.escalationHideBtn : copy.escalationPreviewBtn}
              </button>
            ) : null}
          </div>
          {mode === "air-gapped" ? (
            <p className="chud-muted">{copy.escalationLocked}</p>
          ) : (
            <>
              <p className="chud-muted">{copy.escalationDesc}</p>
              {showEscalation ? (
                <div className="chud-escalation-box">
                  <span>{copy.escalationSummary(estimatedEscalationTokens, estimatedEscalationCost)}</span>
                </div>
              ) : null}
            </>
          )}
        </div>
      </section>
    </div>
  );
}

export default ComputeHudPopover;
