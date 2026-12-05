import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Check, Columns2, Copy, GitCompare, Link2, ShieldCheck, X } from "lucide-react";
import { isLocalModelEndpoint } from "../computeHud/localEndpoint";
import type { Locale } from "../types";
import { ArenaComposerBar } from "./ArenaComposerBar";
import {
  arenaCopy,
  formatCost,
  formatKvHit,
  formatSpeed,
  formatTtft,
  type ArenaContenderView,
  type ArenaModelOption,
  type ArenaStateView,
} from "./arenaCopy";
import { computeArenaLineDiff } from "./arenaDiff";
import { parseArenaThinkBlocks } from "./arenaThink";
import "./arena.css";

export interface ArenaTurnViewProps {
  open: boolean;
  locale: Locale;
  onClose: () => void;
  onWinnerPicked?: () => void;
}

const LAST_PAIR_KEY = "beichen:arena-last-pair:v1";
const NARROW_BREAKPOINT = 1040;

function readSavedPair(): { left?: string; right?: string } {
  try {
    const raw = window.localStorage.getItem(LAST_PAIR_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function savePair(left: string, right: string) {
  try {
    window.localStorage.setItem(LAST_PAIR_KEY, JSON.stringify({ left, right }));
  } catch {
    // Ignore storage restriction.
  }
}

export function ArenaTurnView({ open, locale, onClose, onWinnerPicked }: ArenaTurnViewProps) {
  const copy = arenaCopy(locale);
  const [arena, setArena] = useState<ArenaStateView | null>(null);
  const [models, setModels] = useState<ArenaModelOption[]>([]);
  const [leftKey, setLeftKey] = useState("");
  const [rightKey, setRightKey] = useState("");
  const [prompt, setPrompt] = useState("");
  const [syncScroll, setSyncScroll] = useState(true);
  const [highlightDiff, setHighlightDiff] = useState(false);
  const [narrow, setNarrow] = useState(() => (typeof window !== "undefined" ? window.innerWidth < NARROW_BREAKPOINT : false));
  const [activeTab, setActiveTab] = useState<"left" | "right" | "diff">("left");
  const [airGapped, setAirGapped] = useState(false);
  const [pickingSide, setPickingSide] = useState<"left" | "right" | null>(null);
  const [copiedSide, setCopiedSide] = useState<"left" | "right" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const stageRef = useRef<HTMLElement>(null);
  const leftBodyRef = useRef<HTMLDivElement>(null);
  const rightBodyRef = useRef<HTMLDivElement>(null);
  const syncingScrollRef = useRef(false);
  const winnerCloseTimerRef = useRef<number | null>(null);

  // Arena and Branch DAG are mutually exclusive overlays.
  useEffect(() => {
    if (!open) return;
    window.dispatchEvent(new CustomEvent("beichen:wave4-command", { detail: { action: "branch-dag", open: false } }));
    return () => {
      if (winnerCloseTimerRef.current !== null) {
        window.clearTimeout(winnerCloseTimerRef.current);
        winnerCloseTimerRef.current = null;
      }
    };
  }, [open]);

  // Track responsive collapse below 1040px (including 800x600 narrow viewport).
  useEffect(() => {
    if (!open) return;
    const updateNarrow = () => {
      const w = window.innerWidth;
      setNarrow(w < NARROW_BREAKPOINT);
    };
    updateNarrow();
    window.addEventListener("resize", updateNarrow);
    return () => window.removeEventListener("resize", updateNarrow);
  }, [open]);

  // Load privacy mode + available models + existing Arena status when opened.
  useEffect(() => {
    if (!open) return;
    setError(null);
    const raf = window.requestAnimationFrame(() => stageRef.current?.focus({ preventScroll: true }));

    let alive = true;
    const loadContext = async () => {
      try {
        const privacy = await window.beichen?.localCompute?.getPrivacyMode?.().catch(() => "cloud");
        if (alive) setAirGapped(privacy === "air-gapped");
      } catch {
        // Ignore when localCompute domain is not loaded.
      }

      try {
        const current = (await window.beichen?.arena?.status?.()) as ArenaStateView | null;
        if (alive && current) {
          setArena(current);
          setPrompt(current.prompt || "");
          if (current.compareDiff) setHighlightDiff(true);
        }
      } catch {
        // Ignore status error on fresh open.
      }

      const discovered: ArenaModelOption[] = [];
      const seen = new Set<string>();
      const pushOption = (opt: ArenaModelOption) => {
        if (seen.has(opt.key)) return;
        seen.add(opt.key);
        discovered.push(opt);
      };

      try {
        const customs = (await window.beichen?.listCustomApis?.()) || [];
        for (const item of customs) {
          if (!item?.providerId || !item?.modelId) continue;
          const local = isLocalModelEndpoint(item.baseUrl);
          pushOption({
            key: `${item.providerId}::${item.modelId}`,
            provider: item.providerId,
            modelId: item.modelId,
            label: item.name || item.modelName || item.modelId,
            baseUrl: item.baseUrl,
            runtimeKind: local ? "local" : "cloud",
          });
        }
      } catch {
        // Ignore custom API discovery failure.
      }

      try {
        const providers = (await window.beichen?.listProviders?.()) || [];
        for (const provider of providers) {
          if (!provider?.id || !provider.ready) continue;
          const list = (await window.beichen?.listModels?.(provider.id).catch(() => [])) || [];
          for (const model of list.slice(0, 6)) {
            if (!model?.id) continue;
            const modelBaseUrl = (model as { baseUrl?: string }).baseUrl;
            const localProviderHint = /^(?:local[-_]|ollama|lm[-_]?studio|llama[-_.]?(?:cpp|server)|vllm|sglang)/i.test(provider.id);
            const local = isLocalModelEndpoint(modelBaseUrl) || (!modelBaseUrl && localProviderHint);
            pushOption({
              key: `${provider.id}::${model.id}`,
              provider: provider.id,
              modelId: model.id,
              label: model.name || model.id,
              baseUrl: modelBaseUrl,
              runtimeKind: local ? "local" : "cloud",
            });
          }
        }
      } catch {
        // Ignore provider listing errors when offline.
      }

      if (!alive) return;
      setModels(discovered);
      const saved = readSavedPair();
      const firstValid = discovered.find((m) => m.key === saved.left) ?? discovered[0];
      const secondValid = discovered.find((m) => m.key === saved.right && m.key !== firstValid?.key)
        ?? discovered.find((m) => m.key !== firstValid?.key)
        ?? firstValid;
      if (firstValid) setLeftKey((cur) => cur || firstValid.key);
      if (secondValid) setRightKey((cur) => cur || secondValid.key);
    };

    void loadContext();

    const stopPrivacy = window.beichen?.localCompute?.onPrivacyChanged?.((payload) => {
      setAirGapped(payload?.mode === "air-gapped");
    });

    const stopArena = window.beichen?.arena?.onEvent?.((event) => {
      if (!event || typeof event !== "object") return;
      if (event.arena && typeof event.arena === "object") {
        setArena(event.arena as ArenaStateView);
        return;
      }
      if (event.type === "delta" && (event.side === "left" || event.side === "right")) {
        const side = event.side as "left" | "right";
        const delta = typeof event.delta === "string" ? event.delta : "";
        const metrics = event.metrics as ArenaContenderView["metrics"] | undefined;
        setArena((prev) => {
          if (!prev || prev.arenaId !== event.arenaId) return prev;
          const target = prev[side];
          return {
            ...prev,
            [side]: {
              ...target,
              state: "streaming",
              text: target.text + delta,
              metrics: metrics ? { ...target.metrics, ...metrics } : target.metrics,
            },
          };
        });
      } else if ((event.type === "contender_start" || event.type === "contender_end") && (event.side === "left" || event.side === "right")) {
        const side = event.side as "left" | "right";
        const contender = event.contender as ArenaContenderView | undefined;
        if (!contender) return;
        setArena((prev) => (prev && prev.arenaId === event.arenaId ? { ...prev, [side]: contender } : prev));
      }
    });

    return () => {
      alive = false;
      window.cancelAnimationFrame(raf);
      stopPrivacy?.();
      stopArena?.();
    };
  }, [open]);

  const handleStart = useCallback(async () => {
    const api = window.beichen?.arena;
    if (!api) return;
    const leftModel = models.find((m) => m.key === leftKey);
    const rightModel = models.find((m) => m.key === rightKey);
    if (!leftModel || !rightModel || !prompt.trim()) return;
    if (airGapped && (leftModel.runtimeKind !== "local" || rightModel.runtimeKind !== "local")) {
      setError(copy.airGapBlocked);
      return;
    }

    setError(null);
    savePair(leftKey, rightKey);
    try {
      const started = (await api.start({
        prompt: prompt.trim(),
        left: {
          provider: leftModel.provider,
          modelId: leftModel.modelId,
          label: leftModel.label,
          baseUrl: leftModel.baseUrl,
        },
        right: {
          provider: rightModel.provider,
          modelId: rightModel.modelId,
          label: rightModel.label,
          baseUrl: rightModel.baseUrl,
        },
        compareDiff: highlightDiff,
      })) as unknown as ArenaStateView;
      setArena(started);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg.includes("arena_airgap_cloud_blocked") ? copy.airGapBlocked : msg);
    }
  }, [airGapped, copy.airGapBlocked, highlightDiff, leftKey, models, prompt, rightKey]);

  const handleCancel = useCallback(async () => {
    if (!arena?.arenaId) return;
    await window.beichen?.arena?.cancel?.(arena.arenaId).catch(() => undefined);
  }, [arena?.arenaId]);

  const handlePickWinner = useCallback(async (side: "left" | "right") => {
    if (!arena?.arenaId || pickingSide) return;
    setPickingSide(side);
    setError(null);
    try {
      const result = (await window.beichen?.arena?.pickWinner?.({
        arenaId: arena.arenaId,
        side,
      })) as { arena?: ArenaStateView } | undefined;
      if (result?.arena) setArena(result.arena);
      onWinnerPicked?.();
      if (winnerCloseTimerRef.current !== null) {
        window.clearTimeout(winnerCloseTimerRef.current);
      }
      winnerCloseTimerRef.current = window.setTimeout(() => {
        winnerCloseTimerRef.current = null;
        onClose();
      }, 1200);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPickingSide(null);
    }
  }, [arena?.arenaId, onClose, onWinnerPicked, pickingSide]);

  const handleCopy = useCallback(async (side: "left" | "right", text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedSide(side);
      window.setTimeout(() => setCopiedSide((cur) => (cur === side ? null : cur)), 1500);
    } catch {
      // Ignore clipboard denial in restricted environments.
    }
  }, []);

  const handleSyncedScroll = useCallback((source: "left" | "right") => {
    if (!syncScroll || syncingScrollRef.current) return;
    const from = source === "left" ? leftBodyRef.current : rightBodyRef.current;
    const to = source === "left" ? rightBodyRef.current : leftBodyRef.current;
    if (!from || !to) return;
    const maxFrom = Math.max(1, from.scrollHeight - from.clientHeight);
    const maxTo = Math.max(0, to.scrollHeight - to.clientHeight);
    const ratio = from.scrollTop / maxFrom;
    syncingScrollRef.current = true;
    to.scrollTop = Math.round(ratio * maxTo);
    window.requestAnimationFrame(() => {
      syncingScrollRef.current = false;
    });
  }, [syncScroll]);

  const parsedLeft = useMemo(() => parseArenaThinkBlocks(arena?.left.text || ""), [arena?.left.text]);
  const parsedRight = useMemo(() => parseArenaThinkBlocks(arena?.right.text || ""), [arena?.right.text]);

  const diff = useMemo(
    () => computeArenaLineDiff(
      parsedLeft.answer || arena?.left.text || "",
      parsedRight.answer || arena?.right.text || "",
    ),
    [arena?.left.text, arena?.right.text, parsedLeft.answer, parsedRight.answer],
  );

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }
  };

  if (!open) return null;

  const isRunning = arena?.state === "running";

  const statusBadge = (contender: ArenaContenderView) => {
    if (contender.state === "streaming") return <span className="wb-badge wb-badge--wait">{copy.running}</span>;
    if (contender.state === "completed") return <span className="wb-badge wb-badge--success">{copy.ready}</span>;
    if (contender.state === "failed") return <span className="wb-badge wb-badge--error">{copy.failed}</span>;
    if (contender.state === "cancelled") return <span className="wb-badge">{copy.cancelled}</span>;
    return <span className="wb-badge">{copy.queued}</span>;
  };

  const renderContenderPane = (contender: ArenaContenderView) => {
    const isWinner = arena?.winnerSide === contender.side;
    const parsed = contender.side === "left" ? parsedLeft : parsedRight;
    const sideLines = contender.side === "left" ? diff.leftLines : diff.rightLines;
    const bodyRef = contender.side === "left" ? leftBodyRef : rightBodyRef;
    const canPick = Boolean(contender.text.trim()) && !arena?.winnerSide && pickingSide === null;
    const visibleText = parsed.answer || (parsed.thoughts.length === 0 ? contender.text : "");

    return (
      <article
        key={contender.side}
        className="wb-arena-pane"
        data-arena-pane={contender.side}
        data-winner={isWinner ? "true" : "false"}
      >
        <header className="wb-arena-pane-head">
          <div className="wb-arena-pane-identity">
            <span className="wb-arena-pane-name" title={contender.label}>
              {contender.label}
            </span>
            <span className={contender.runtimeKind === "local" ? "wb-badge wb-badge--success" : "wb-badge"}>
              {contender.runtimeKind === "local" ? copy.localTag : copy.cloudTag}
            </span>
          </div>
          {statusBadge(contender)}
        </header>

        <div
          ref={bodyRef}
          className="wb-arena-pane-body"
          data-arena-body={contender.side}
          onScroll={() => handleSyncedScroll(contender.side)}
        >
          {contender.error ? (
            <p className="wb-arena-error" role="alert">{contender.error}</p>
          ) : (
            <>
              {parsed.thoughts.length > 0 ? (
                <details className="wb-disclosure wb-arena-think" data-arena-think={contender.side}>
                  <summary>
                    {parsed.thinkingInProgress ? copy.thinkingStreaming : copy.thinkingLabel}
                  </summary>
                  <pre className="wb-arena-think-body">{parsed.thoughts.join("\n\n")}</pre>
                </details>
              ) : null}
              {highlightDiff && sideLines.length > 0 ? (
                <div className="wb-arena-diff-lines" data-arena-diff-active="true">
                  {sideLines.map((line) => (
                    <div
                      key={line.lineNumber}
                      className={line.different ? "wb-arena-diff-line wb-arena-diff-line--diff" : "wb-arena-diff-line"}
                      data-diff-line={line.different ? "changed" : "same"}
                    >
                      {line.text || "\u00A0"}
                    </div>
                  ))}
                </div>
              ) : (
                <pre className="wb-arena-plain-text">
                  {visibleText || (contender.state === "streaming" && parsed.thoughts.length === 0 ? copy.running : "")}
                </pre>
              )}
            </>
          )}
        </div>

        <div className="wb-arena-pane-metrics" data-arena-metrics={contender.side}>
          <span className="wb-arena-metric-item">
            <span>{copy.ttftLabel}</span>
            <span className="wb-arena-metric-value">{formatTtft(contender.metrics.ttftMs)}</span>
          </span>
          <span className="wb-arena-metric-item">
            <span>{copy.speedLabel}</span>
            <span className="wb-arena-metric-value">{formatSpeed(contender.metrics.decodeTokPerSec)}</span>
          </span>
          <span className="wb-arena-metric-item">
            <span>{copy.kvLabel}</span>
            <span className="wb-arena-metric-value">{formatKvHit(contender.metrics.kvCacheHitPct)}</span>
          </span>
          <span className="wb-arena-metric-item">
            <span className="wb-arena-metric-value" data-arena-cost={contender.side}>
              {formatCost(contender, locale)}
            </span>
          </span>
        </div>

        <footer className="wb-arena-pane-actions">
          <button
            type="button"
            className={isWinner ? "wb-btn wb-btn--sm wb-btn--primary" : "wb-btn wb-btn--sm wb-arena-pick-btn"}
            data-arena-pick={contender.side}
            disabled={!canPick}
            onClick={() => void handlePickWinner(contender.side)}
          >
            <Check size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>
              {pickingSide === contender.side
                ? copy.picking
                : isWinner
                  ? copy.picked
                  : copy.pickWinner}
            </span>
          </button>
          <button
            type="button"
            className="wb-btn wb-btn--sm wb-btn--ghost"
            disabled={!contender.text}
            onClick={() => void handleCopy(contender.side, contender.text)}
          >
            <Copy size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>{copiedSide === contender.side ? copy.copied : copy.copyReply}</span>
          </button>
        </footer>
      </article>
    );
  };

  const renderUnifiedDiffPane = () => (
    <article className="wb-arena-pane" data-arena-pane="diff">
      <header className="wb-arena-pane-head">
        <span className="wb-arena-pane-name">{copy.diffTab}</span>
        <span className="wb-badge">{copy.diffSummary(diff.differingCount)}</span>
      </header>
      <div className="wb-arena-pane-body">
        <div className="wb-arena-diff-lines" data-arena-diff-active="true">
          {diff.unified.map((line, idx) => (
            <div
              key={idx}
              className={
                line.kind === "added"
                  ? "wb-arena-diff-line wb-arena-diff-line--added"
                  : line.kind === "removed"
                    ? "wb-arena-diff-line wb-arena-diff-line--removed"
                    : "wb-arena-diff-line"
              }
            >
              {line.kind === "added" ? "+ " : line.kind === "removed" ? "− " : "  "}
              {line.text}
            </div>
          ))}
        </div>
      </div>
    </article>
  );

  return (
    <div
      className="wb-arena-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        ref={stageRef}
        className="wb-arena-stage"
        role="dialog"
        aria-modal="true"
        aria-label={copy.title}
        tabIndex={-1}
        data-arena-stage="true"
        data-arena-layout={narrow ? "narrow" : "wide"}
        onKeyDown={handleKeyDown}
      >
        <header className="wb-arena-header">
          <div className="wb-arena-title-group">
            <Columns2 size={16} strokeWidth={1.75} aria-hidden="true" />
            <h2 className="wb-arena-title">{copy.title}</h2>
            <span className="wb-badge" data-arena-isolation="read-only-snapshot">
              <ShieldCheck size={12} strokeWidth={1.75} aria-hidden="true" />
              <span>{copy.readOnlyBadge}</span>
            </span>
            {airGapped ? (
              <span className="wb-badge wb-badge--success">{copy.airGapBadge}</span>
            ) : null}
          </div>

          <div className="wb-arena-toolbar">
            {!narrow ? (
              <button
                type="button"
                className="wb-btn wb-btn--sm"
                aria-pressed={syncScroll}
                data-arena-sync-scroll="true"
                onClick={() => setSyncScroll((v) => !v)}
              >
                <Link2 size={14} strokeWidth={1.75} aria-hidden="true" />
                <span>{copy.syncScroll}</span>
              </button>
            ) : null}
            <button
              type="button"
              className="wb-btn wb-btn--sm"
              aria-pressed={highlightDiff}
              data-arena-diff-toggle="true"
              onClick={() => setHighlightDiff((v) => !v)}
            >
              <GitCompare size={14} strokeWidth={1.75} aria-hidden="true" />
              <span>{copy.highlightDiff}</span>
            </button>
            <button
              type="button"
              className="wb-icon-btn"
              aria-label={copy.close}
              title={copy.close}
              onClick={onClose}
            >
              <X size={16} strokeWidth={1.75} aria-hidden="true" />
            </button>
          </div>
        </header>

        <ArenaComposerBar
          open={open}
          locale={locale}
          onClose={onClose}
          embedded
          models={models}
          leftKey={leftKey}
          rightKey={rightKey}
          prompt={prompt}
          running={isRunning}
          airGapped={airGapped}
          error={error}
          onLeftChange={setLeftKey}
          onRightChange={setRightKey}
          onPromptChange={setPrompt}
          onStart={() => void handleStart()}
          onCancel={() => void handleCancel()}
        />

        {arena ? (
          <>
            {narrow ? (
              <div className="wb-arena-narrow-bar">
                <div className="wb-segmented" role="tablist" aria-label={copy.title} data-arena-segmented="true">
                  <button
                    type="button"
                    role="tab"
                    className="wb-segment"
                    aria-selected={activeTab === "left"}
                    onClick={() => setActiveTab("left")}
                  >
                    {arena.left.label || copy.modelA}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    className="wb-segment"
                    aria-selected={activeTab === "right"}
                    onClick={() => setActiveTab("right")}
                  >
                    {arena.right.label || copy.modelB}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    className="wb-segment"
                    aria-selected={activeTab === "diff"}
                    onClick={() => setActiveTab("diff")}
                  >
                    {copy.diffTab}
                  </button>
                </div>
              </div>
            ) : null}

            <div className={narrow ? "wb-arena-columns wb-arena-columns--single" : "wb-arena-columns"}>
              {narrow
                ? activeTab === "left"
                  ? renderContenderPane(arena.left)
                  : activeTab === "right"
                    ? renderContenderPane(arena.right)
                    : renderUnifiedDiffPane()
                : (
                  <>
                    {renderContenderPane(arena.left)}
                    {renderContenderPane(arena.right)}
                  </>
                )}
            </div>

            {arena.winnerSide ? (
              <div className="wb-arena-winner-banner" data-arena-winner-banner="true">
                <span>{copy.winnerNote}</span>
                <button type="button" className="wb-btn wb-btn--sm" onClick={onClose}>
                  {copy.close}
                </button>
              </div>
            ) : null}
          </>
        ) : (
          <div className="wb-arena-empty">
            <p>{copy.emptyPromptHint}</p>
          </div>
        )}
      </section>
    </div>
  );
}

export default ArenaTurnView;
