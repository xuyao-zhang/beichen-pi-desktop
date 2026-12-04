import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, EyeOff, Lock, Pin, RotateCcw, Shield, Trash2, X } from "lucide-react";
import type { Locale } from "../types";
import { contextXrayCopy, formatCompactCount } from "./contextXrayCopy";
import "./contextXray.css";

export interface ContextXRayPopoverProps {
  open: boolean;
  locale: Locale;
  onClose: () => void;
}

export interface ContextXRayBlock {
  entryId: string;
  zone: "zone0" | "zone1" | "zone2";
  aboveKvBoundary: boolean;
  role: string;
  toolName: string | null;
  targetPath: string;
  title: string;
  preview: string;
  rawTokens: number;
  activeTokens: number;
  savedTokens: number;
  charCount: number;
  byteCount: number;
  directive: "none" | "pin" | "mask" | "evict";
  isError: boolean;
  protectedError: boolean;
  canPin: boolean;
  canMask: boolean;
  canEvict: boolean;
  kvInvalidationRisk: boolean;
  autoMaskCandidate?: boolean;
  bloated?: boolean;
  locked?: boolean;
}

export interface ContextXRaySnapshot {
  v: number;
  sessionId: string;
  contextWindow: number;
  zone0Hash: string;
  zone0Tokens: number;
  zone1Tokens: number;
  zone2Tokens: number;
  totalRawTokens: number;
  totalActiveTokens: number;
  totalSavedTokens: number;
  usagePct: number;
  kvBoundaryIndex: number;
  kvBoundaryTokens: number;
  kvCacheHitPct: number;
  maskableCount: number;
  maskableSavingsTokens: number;
  protectedErrorCount: number;
  activeDirectiveCount: number;
  modelProvider?: string;
  modelId?: string;
  isLocalModel?: boolean;
  blocks: ContextXRayBlock[];
}

type FilterKind = "all" | "tools" | "large";
type ZoneId = "zone0" | "zone1" | "zone2";

function parseSnapshot(raw: Record<string, unknown> | null | undefined): ContextXRaySnapshot | null {
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.blocks)) return null;
  return raw as unknown as ContextXRaySnapshot;
}

export function ContextXRayPopover({ open, locale, onClose }: ContextXRayPopoverProps) {
  const copy = contextXrayCopy(locale);
  const [snapshot, setSnapshot] = useState<ContextXRaySnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [filter, setFilter] = useState<FilterKind>("all");
  const [hoveredZone, setHoveredZone] = useState<ZoneId | null>(null);
  const [pendingGuard, setPendingGuard] = useState<{ entryId: string; action: "mask" | "evict" } | null>(null);
  const dialogRef = useRef<HTMLElement>(null);

  const loadSnapshot = useCallback(async () => {
    const api = window.beichen?.contextXray;
    if (!api) {
      setError(copy.unavailable);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const data = await api.inspect();
      setSnapshot(parseSnapshot(data));
    } catch (err) {
      setError(err instanceof Error ? err.message : copy.unavailable);
    } finally {
      setLoading(false);
    }
  }, [copy.unavailable]);

  useEffect(() => {
    if (!open) return;
    setNotice(null);
    setPendingGuard(null);
    void loadSnapshot();
    const stop = window.beichen?.contextXray?.onChanged?.(() => {
      void loadSnapshot();
    });
    window.requestAnimationFrame(() => dialogRef.current?.focus({ preventScroll: true }));
    return () => {
      stop?.();
    };
  }, [open, loadSnapshot]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      if (pendingGuard) {
        setPendingGuard(null);
        return;
      }
      onClose();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, onClose, pendingGuard]);

  const executeDirective = useCallback(async (entryId: string, action: "pin" | "mask" | "evict" | "restore") => {
    const api = window.beichen?.contextXray;
    if (!api) return;
    setBusy(true);
    setError(null);
    setPendingGuard(null);
    try {
      const updated = await api.applyDirective({ entryId, action });
      const parsed = parseSnapshot(updated);
      if (parsed) setSnapshot(parsed);
    } catch (err) {
      setError(err instanceof Error ? err.message : copy.unavailable);
    } finally {
      setBusy(false);
    }
  }, [copy.unavailable]);

  const requestBlockAction = useCallback((block: ContextXRayBlock, action: "pin" | "mask" | "evict" | "restore") => {
    if ((action === "mask" || action === "evict") && block.kvInvalidationRisk && block.directive === "none") {
      setPendingGuard({ entryId: block.entryId, action });
      return;
    }
    void executeDirective(block.entryId, action);
  }, [executeDirective]);

  const handleMaskOldOutputs = useCallback(async () => {
    const api = window.beichen?.contextXray;
    if (!api) return;
    setBusy(true);
    setError(null);
    setPendingGuard(null);
    try {
      const result = await api.maskOldOutputs({ protectLastTurns: 2 });
      const parsed = parseSnapshot(result);
      if (parsed) setSnapshot(parsed);
      const maskedCount = typeof result.maskedCount === "number" ? result.maskedCount : 0;
      const saved = typeof result.estimatedSavedTokens === "number" ? result.estimatedSavedTokens : 0;
      if (maskedCount > 0) {
        setNotice(copy.maskSuccess(maskedCount, formatCompactCount(saved)));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : copy.unavailable);
    } finally {
      setBusy(false);
    }
  }, [copy]);

  const handleRestoreAll = useCallback(async () => {
    const api = window.beichen?.contextXray;
    if (!api) return;
    setBusy(true);
    setError(null);
    setPendingGuard(null);
    try {
      const result = await api.restoreAll();
      const parsed = parseSnapshot(result);
      if (parsed) setSnapshot(parsed);
      setNotice(copy.restoreSuccess);
    } catch (err) {
      setError(err instanceof Error ? err.message : copy.unavailable);
    } finally {
      setBusy(false);
    }
  }, [copy]);

  const { toolCount, largeCount, zone0Blocks, zone1Blocks, zone2Blocks } = useMemo(() => {
    const all = snapshot?.blocks || [];
    const tools = all.filter((b) => b.role === "toolResult");
    const large = all.filter((b) => !b.locked && b.rawTokens >= 1_000);
    const matches = (block: ContextXRayBlock) => {
      if (filter === "tools") return block.locked || block.role === "toolResult";
      if (filter === "large") return block.locked || block.rawTokens >= 1_000;
      return true;
    };
    return {
      toolCount: tools.length,
      largeCount: large.length,
      zone0Blocks: all.filter((b) => b.zone === "zone0" && matches(b)),
      zone1Blocks: all.filter((b) => b.zone === "zone1" && matches(b)),
      zone2Blocks: all.filter((b) => b.zone === "zone2" && matches(b)),
    };
  }, [snapshot, filter]);

  if (!open) return null;

  const totalWindow = Math.max(1, snapshot?.contextWindow || 128_000);
  const totalActive = snapshot?.totalActiveTokens || 0;
  const denom = Math.max(totalWindow, totalActive, 1);
  const zone0Pct = snapshot ? Math.max(2, (snapshot.zone0Tokens / denom) * 100) : 0;
  const zone1Pct = snapshot && snapshot.zone1Tokens > 0 ? Math.max(2, (snapshot.zone1Tokens / denom) * 100) : 0;
  const zone2Pct = snapshot && snapshot.zone2Tokens > 0 ? Math.max(2, (snapshot.zone2Tokens / denom) * 100) : 0;
  const isCliff = (snapshot?.usagePct || 0) >= 85;
  const hasBloatedZone2 = zone2Blocks.some((b) => b.bloated && b.directive === "none");

  const renderBlockRow = (block: ContextXRayBlock) => {
    const isHighlighted = hoveredZone === block.zone;
    const isGuardOpen = pendingGuard?.entryId === block.entryId;
    const iconTone = block.locked
      ? "good"
      : block.protectedError
        ? "fail"
        : block.directive === "pin"
          ? "accent"
          : block.bloated && block.directive === "none"
            ? "wait"
            : undefined;

    return (
      <div
        key={block.entryId}
        className="wb-xray-row"
        data-zone={block.zone}
        data-directive={block.directive}
        data-highlighted={isHighlighted ? "true" : undefined}
        onPointerEnter={() => setHoveredZone(block.zone)}
        onPointerLeave={() => setHoveredZone((current) => (current === block.zone ? null : current))}
      >
        <div className="wb-xray-row-main">
          <div className="wb-xray-row-info">
            <span className="wb-xray-row-icon" data-tone={iconTone} aria-hidden="true">
              {block.locked ? <Lock size={14} /> : block.protectedError ? <Shield size={14} /> : block.bloated ? <AlertTriangle size={14} /> : <Pin size={14} />}
            </span>
            <span className="wb-xray-row-title" title={block.preview || block.title}>
              {block.title}
            </span>
          </div>
          <div className="wb-xray-row-meta">
            <span>
              {block.savedTokens > 0
                ? `${formatCompactCount(block.activeTokens)} / ${formatCompactCount(block.rawTokens)}`
                : formatCompactCount(block.activeTokens)}
            </span>
            {block.locked ? (
              <span className="wb-badge">{copy.locked}</span>
            ) : block.protectedError ? (
              <span className="wb-badge" title={copy.protectedErrorTitle}>{copy.protectedError}</span>
            ) : (
              <div className="wb-xray-row-actions">
                {block.directive !== "none" ? (
                  <span className="wb-badge">
                    {block.directive === "pin" ? copy.pinned : block.directive === "mask" ? copy.masked : copy.evicted}
                  </span>
                ) : null}
                {block.directive !== "none" ? (
                  <button
                    type="button"
                    className="wb-btn wb-btn--ghost wb-btn--sm"
                    disabled={busy}
                    onClick={() => requestBlockAction(block, "restore")}
                  >
                    <RotateCcw size={13} aria-hidden="true" />
                    {copy.actionRestore}
                  </button>
                ) : (
                  <>
                    {block.canPin ? (
                      <button
                        type="button"
                        className="wb-btn wb-btn--ghost wb-btn--sm"
                        aria-pressed={false}
                        disabled={busy}
                        onClick={() => requestBlockAction(block, "pin")}
                      >
                        <Pin size={13} aria-hidden="true" />
                        {copy.actionPin}
                      </button>
                    ) : null}
                    {block.canMask ? (
                      <button
                        type="button"
                        className="wb-btn wb-btn--ghost wb-btn--sm"
                        disabled={busy}
                        onClick={() => requestBlockAction(block, "mask")}
                      >
                        <EyeOff size={13} aria-hidden="true" />
                        {copy.actionMask}
                      </button>
                    ) : null}
                    {block.canEvict ? (
                      <button
                        type="button"
                        className="wb-btn wb-btn--ghost wb-btn--sm"
                        disabled={busy}
                        onClick={() => requestBlockAction(block, "evict")}
                      >
                        <Trash2 size={13} aria-hidden="true" />
                        {copy.actionEvict}
                      </button>
                    ) : null}
                  </>
                )}
              </div>
            )}
          </div>
        </div>

        {isGuardOpen && pendingGuard ? (
          <div className="wb-xray-kv-guard" role="alert">
            <span>{copy.kvWarnMessage}</span>
            <div className="wb-xray-kv-guard-actions">
              <button
                type="button"
                className="wb-btn wb-btn--sm"
                disabled={busy}
                onClick={() => void executeDirective(pendingGuard.entryId, pendingGuard.action)}
              >
                {copy.kvWarnProceed}
              </button>
              <button
                type="button"
                className="wb-btn wb-btn--ghost wb-btn--sm"
                onClick={() => setPendingGuard(null)}
              >
                {copy.kvWarnCancel}
              </button>
            </div>
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <div className="wb-xray-backdrop" onMouseDown={onClose}>
      <section
        ref={dialogRef}
        className="wb-xray-popover"
        role="dialog"
        aria-modal="true"
        aria-label={copy.title}
        tabIndex={-1}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="wb-xray-header">
          <div className="wb-xray-title-group">
            <h2>{copy.title}</h2>
            {snapshot?.zone0Hash ? (
              <span className="wb-xray-status-pill" title={`SHA-256 ${snapshot.zone0Hash}`}>
                {copy.prefixStable}
              </span>
            ) : null}
          </div>
          <div className="wb-xray-capacity">
            {snapshot ? (
              <span>
                {formatCompactCount(snapshot.totalActiveTokens)} / {formatCompactCount(snapshot.contextWindow)} · {snapshot.usagePct.toFixed(0)}%
              </span>
            ) : null}
            <button type="button" className="wb-icon-btn" aria-label={copy.close} onClick={onClose}>
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        </header>

        {snapshot ? (
          <div className="wb-xray-bar-section">
            <div className="wb-xray-bar-track" role="group" aria-label={copy.title}>
              <button
                type="button"
                className="wb-xray-seg"
                data-zone="zone0"
                data-active={hoveredZone === "zone0" ? "true" : undefined}
                data-dimmed={hoveredZone && hoveredZone !== "zone0" ? "true" : undefined}
                style={{ width: `${zone0Pct}%` }}
                title={`${copy.zone0Label}: ${formatCompactCount(snapshot.zone0Tokens)}`}
                aria-label={`${copy.zone0Label}: ${formatCompactCount(snapshot.zone0Tokens)}`}
                onPointerEnter={() => setHoveredZone("zone0")}
                onPointerLeave={() => setHoveredZone(null)}
              />
              {zone1Pct > 0 ? (
                <button
                  type="button"
                  className="wb-xray-seg"
                  data-zone="zone1"
                  data-active={hoveredZone === "zone1" ? "true" : undefined}
                  data-dimmed={hoveredZone && hoveredZone !== "zone1" ? "true" : undefined}
                  style={{ width: `${zone1Pct}%` }}
                  title={`${copy.zone1Label}: ${formatCompactCount(snapshot.zone1Tokens)}`}
                  aria-label={`${copy.zone1Label}: ${formatCompactCount(snapshot.zone1Tokens)}`}
                  onPointerEnter={() => setHoveredZone("zone1")}
                  onPointerLeave={() => setHoveredZone(null)}
                />
              ) : null}
              <span className="wb-xray-kv-marker" title={copy.kvBoundary} aria-hidden="true" />
              {zone2Pct > 0 ? (
                <button
                  type="button"
                  className="wb-xray-seg"
                  data-zone="zone2"
                  data-bloated={hasBloatedZone2 ? "true" : undefined}
                  data-cliff={isCliff ? "true" : undefined}
                  data-active={hoveredZone === "zone2" ? "true" : undefined}
                  data-dimmed={hoveredZone && hoveredZone !== "zone2" ? "true" : undefined}
                  style={{ width: `${zone2Pct}%` }}
                  title={`${copy.zone2Label}: ${formatCompactCount(snapshot.zone2Tokens)}`}
                  aria-label={`${copy.zone2Label}: ${formatCompactCount(snapshot.zone2Tokens)}`}
                  onPointerEnter={() => setHoveredZone("zone2")}
                  onPointerLeave={() => setHoveredZone(null)}
                />
              ) : null}
            </div>
            <div className="wb-xray-bar-legend">
              <div className="wb-xray-legend-items">
                <span className="wb-xray-legend-chip">
                  <i className="wb-xray-dot" data-zone="zone0" />
                  Zone 0 · {formatCompactCount(snapshot.zone0Tokens)}
                </span>
                <span className="wb-xray-legend-chip">
                  <i className="wb-xray-dot" data-zone="zone1" />
                  Zone 1 · {formatCompactCount(snapshot.zone1Tokens)}
                </span>
                <span className="wb-xray-legend-chip">
                  <i className="wb-xray-dot" data-zone="zone2" />
                  Zone 2 · {formatCompactCount(snapshot.zone2Tokens)}
                </span>
              </div>
              <span>
                {copy.cacheHitLabel(snapshot.kvCacheHitPct)}
                {snapshot.totalSavedTokens > 0 ? ` · ${copy.savedTokens(formatCompactCount(snapshot.totalSavedTokens))}` : ""}
              </span>
            </div>
          </div>
        ) : null}

        <div className="wb-xray-toolbar">
          <div className="wb-segmented" role="tablist" aria-label={copy.blocksLabel}>
            <button type="button" role="tab" aria-selected={filter === "all"} onClick={() => setFilter("all")}>
              {copy.filterAll}
            </button>
            <button type="button" role="tab" aria-selected={filter === "tools"} onClick={() => setFilter("tools")}>
              {copy.filterTools(toolCount)}
            </button>
            <button type="button" role="tab" aria-selected={filter === "large"} onClick={() => setFilter("large")}>
              {copy.filterLarge(largeCount)}
            </button>
          </div>
          <div className="wb-xray-bulk-actions">
            <button
              type="button"
              className="wb-btn wb-btn--sm"
              disabled={busy || !snapshot || snapshot.maskableCount === 0}
              onClick={() => void handleMaskOldOutputs()}
            >
              <EyeOff size={13} aria-hidden="true" />
              {snapshot && snapshot.maskableCount > 0
                ? copy.maskOldOutputs(formatCompactCount(snapshot.maskableSavingsTokens))
                : copy.maskOldOutputsEmpty}
            </button>
            {snapshot && snapshot.activeDirectiveCount > 0 ? (
              <button
                type="button"
                className="wb-btn wb-btn--ghost wb-btn--sm"
                disabled={busy}
                onClick={() => void handleRestoreAll()}
              >
                <RotateCcw size={13} aria-hidden="true" />
                {copy.restoreAll}
              </button>
            ) : null}
          </div>
        </div>

        {notice ? <div className="wb-xray-toast" role="status">{notice}</div> : null}
        {error ? <div className="wb-xray-toast" role="alert">{error}</div> : null}

        <div className="wb-xray-list" aria-label={copy.blocksLabel}>
          {loading && !snapshot ? (
            <p className="wb-empty" role="status">{copy.loading}</p>
          ) : !snapshot || snapshot.blocks.length === 0 ? (
            <p className="wb-empty">{copy.empty}</p>
          ) : (
            <>
              {zone0Blocks.length > 0 ? (
                <>
                  <div className="wb-xray-zone-head">
                    <strong>{copy.zone0Label}</strong>
                    <span>{copy.zone0Desc}</span>
                  </div>
                  {zone0Blocks.map(renderBlockRow)}
                </>
              ) : null}

              {zone1Blocks.length > 0 ? (
                <>
                  <div className="wb-xray-zone-head">
                    <strong>{copy.zone1Label}</strong>
                    <span>{copy.zone1Desc}</span>
                  </div>
                  {zone1Blocks.map(renderBlockRow)}
                </>
              ) : null}

              <div className="wb-xray-kv-divider" role="separator">
                <span>{copy.kvBoundary}</span>
              </div>

              {zone2Blocks.length > 0 ? (
                <>
                  <div className="wb-xray-zone-head">
                    <strong>{copy.zone2Label}</strong>
                    <span>{copy.zone2Desc}</span>
                  </div>
                  {zone2Blocks.map(renderBlockRow)}
                </>
              ) : null}
            </>
          )}
        </div>

        <footer className="wb-xray-footer">
          <span>{copy.nonDestructiveHint}</span>
          {snapshot?.isLocalModel ? <strong>{copy.localFreeCost}</strong> : null}
        </footer>
      </section>
    </div>
  );
}

export default ContextXRayPopover;
