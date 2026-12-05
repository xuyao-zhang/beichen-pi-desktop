import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { GitBranch, GitCompare, GitFork, Trash2, X } from "lucide-react";
import { Keycaps } from "../design/Keycaps.tsx";
import type { Locale } from "../types";
import {
  branchDagCopy,
  formatShortTime,
  type BranchCompareResult,
  type BranchDagNodeView,
  type BranchDagTreeView,
} from "./branchDagCopy";
import "./branchDag.css";

export interface BranchDagScrubberProps {
  open: boolean;
  locale: Locale;
  onClose: () => void;
  onSwitched?: () => void;
}

function laneGraphic(node: BranchDagNodeView, maxLane: number) {
  const lanes = Math.min(4, Math.max(1, maxLane + 1));
  const step = 12;
  const width = 10 + lanes * step;
  const height = 22;
  const cx = 7 + Math.min(3, node.lane) * step;
  const cy = 11;

  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
      {node.parentId ? (
        <path
          d={`M ${cx} 0 L ${cx} ${cy - 4}`}
          className={node.active ? "wb-branch-rail-edge wb-branch-rail-edge--active" : "wb-branch-rail-edge"}
        />
      ) : null}
      {node.childrenIds.length > 0 ? (
        <path
          d={`M ${cx} ${cy + 4} L ${cx} ${height}`}
          className={node.active ? "wb-branch-rail-edge wb-branch-rail-edge--active" : "wb-branch-rail-edge"}
        />
      ) : null}
      {node.isForkPoint ? (
        <path
          d={`M ${cx} ${cy} C ${cx} ${cy + 6}, ${cx + step} ${cy + 4}, ${cx + step} ${height}`}
          className="wb-branch-rail-edge"
        />
      ) : null}
      <circle
        cx={cx}
        cy={cy}
        r={node.active ? 3.5 : 3}
        className={node.active ? "wb-branch-rail-dot wb-branch-rail-dot--active" : "wb-branch-rail-dot"}
      />
    </svg>
  );
}

export function BranchDagScrubber({ open, locale, onClose, onSwitched }: BranchDagScrubberProps) {
  const copy = branchDagCopy(locale);
  const [tree, setTree] = useState<BranchDagTreeView | null>(null);
  const [focusedIndex, setFocusedIndex] = useState(0);
  const [busy, setBusy] = useState<"switch" | "fork" | "prune" | "compare" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [compareResult, setCompareResult] = useState<BranchCompareResult | null>(null);
  const panelRef = useRef<HTMLElement>(null);

  const loadTree = useCallback(async () => {
    const api = window.beichen?.branchDag;
    if (!api) return;
    try {
      const data = (await api.inspectTree()) as unknown as BranchDagTreeView;
      setTree(data);
      const activeIdx = data.nodes.findIndex((n) => n.id === data.activeLeafId);
      setFocusedIndex(activeIdx >= 0 ? activeIdx : Math.max(0, data.nodes.length - 1));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    // Branch DAG and Arena are mutually exclusive overlays.
    window.dispatchEvent(new CustomEvent("beichen:wave4-command", { detail: { action: "arena", open: false } }));
    setError(null);
    setCompareResult(null);
    void loadTree();
    const stop = window.beichen?.branchDag?.onChanged(() => void loadTree());
    const raf = window.requestAnimationFrame(() => panelRef.current?.focus({ preventScroll: true }));
    return () => {
      stop?.();
      window.cancelAnimationFrame(raf);
    };
  }, [open, loadTree]);

  const nodes = useMemo(() => tree?.nodes ?? [], [tree]);
  const focusedNode = nodes[focusedIndex] ?? null;

  const findSiblingIndex = useCallback((direction: -1 | 1) => {
    if (!focusedNode || nodes.length <= 1) return focusedIndex;
    const siblings = nodes
      .map((node, index) => ({ node, index }))
      .filter(({ node }) => node.parentId === focusedNode.parentId);
    if (siblings.length > 1) {
      const pos = siblings.findIndex((item) => item.index === focusedIndex);
      const nextPos = (pos + direction + siblings.length) % siblings.length;
      return siblings[nextPos].index;
    }
    // Otherwise cycle across distinct lanes (branch leaves).
    const leaves = nodes
      .map((node, index) => ({ node, index }))
      .filter(({ node }) => node.isLeaf);
    if (leaves.length > 1) {
      const pos = leaves.findIndex((item) => item.index === focusedIndex);
      const base = pos >= 0 ? pos : 0;
      const nextPos = (base + direction + leaves.length) % leaves.length;
      return leaves[nextPos].index;
    }
    return focusedIndex;
  }, [focusedIndex, focusedNode, nodes]);

  const handleSwitch = useCallback(async (node: BranchDagNodeView) => {
    const api = window.beichen?.branchDag;
    if (!api || busy) return;
    setBusy("switch");
    setError(null);
    try {
      const res = (await api.switchBranch(node.id)) as unknown as { tree?: BranchDagTreeView };
      if (res?.tree) setTree(res.tree);
      onSwitched?.();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }, [busy, onClose, onSwitched]);

  const handleFork = useCallback(async (node: BranchDagNodeView) => {
    const api = window.beichen?.branchDag;
    if (!api || busy) return;
    setBusy("fork");
    setError(null);
    try {
      const res = (await api.forkAtNode(node.id)) as unknown as { tree?: BranchDagTreeView };
      if (res?.tree) setTree(res.tree);
      onSwitched?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }, [busy, onSwitched]);

  const handlePrune = useCallback(async (node: BranchDagNodeView) => {
    const api = window.beichen?.branchDag;
    if (!api || busy || node.active) return;
    setBusy("prune");
    setError(null);
    try {
      const res = (await api.pruneBranch(node.id)) as unknown as { tree?: BranchDagTreeView };
      if (res?.tree) {
        setTree(res.tree);
        setFocusedIndex((idx) => Math.min(idx, Math.max(0, res.tree!.nodes.length - 1)));
      }
      setCompareResult(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }, [busy]);

  const handleCompare = useCallback(async (targetNode?: BranchDagNodeView | null) => {
    const api = window.beichen?.branchDag;
    if (!api || !tree || busy) return;
    if (compareResult && !targetNode) {
      setCompareResult(null);
      return;
    }
    const leftId = tree.activeLeafId || nodes[0]?.id;
    const candidateRight = targetNode && targetNode.id !== leftId
      ? targetNode.id
      : tree.branches.find((b) => b.leafId !== leftId)?.leafId;
    if (!leftId || !candidateRight) return;

    setBusy("compare");
    setError(null);
    try {
      const res = (await api.compareBranches({ leftNodeId: leftId, rightNodeId: candidateRight })) as unknown as BranchCompareResult;
      setCompareResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }, [busy, compareResult, nodes, tree]);

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (nodes.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setFocusedIndex((idx) => Math.min(nodes.length - 1, idx + 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setFocusedIndex((idx) => Math.max(0, idx - 1));
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      setFocusedIndex(findSiblingIndex(1));
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      setFocusedIndex(findSiblingIndex(-1));
    } else if (event.key === "Enter" && focusedNode && !busy) {
      event.preventDefault();
      void handleSwitch(focusedNode);
    }
  };

  if (!open) return null;

  const roleLabel = (role: string) => {
    if (role === "user") return copy.roleUser;
    if (role === "assistant") return copy.roleAssistant;
    return copy.roleSummary;
  };

  const canCompare = Boolean(tree && tree.branches.length >= 2);

  return (
    <div
      className="wb-dag-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        ref={panelRef}
        className={compareResult ? "wb-dag-scrubber wb-dag-scrubber--wide" : "wb-dag-scrubber"}
        role="dialog"
        aria-modal="true"
        aria-label={copy.title}
        tabIndex={-1}
        data-branch-dag-scrubber="true"
        onKeyDown={handleKeyDown}
      >
        <header className="wb-dag-header">
          <div className="wb-dag-title-group">
            <GitBranch size={16} strokeWidth={1.75} aria-hidden="true" />
            <h2 className="wb-dag-title">{copy.title}</h2>
            {tree && tree.branchCount >= 2 ? (
              <span className="wb-badge">{copy.pillBranches(tree.branchCount)}</span>
            ) : null}
          </div>
          <div className="wb-dag-header-actions">
            {canCompare ? (
              <button
                type="button"
                className="wb-btn wb-btn--sm"
                aria-pressed={Boolean(compareResult)}
                onClick={() => void handleCompare(compareResult ? null : focusedNode)}
              >
                <GitCompare size={14} strokeWidth={1.75} aria-hidden="true" />
                <span>{compareResult ? copy.compareClose : copy.compareToggle}</span>
              </button>
            ) : null}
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

        {error ? (
          <div className="wb-dag-error" role="alert">
            {copy.errorPrefix}{error}
          </div>
        ) : null}

        <div className="wb-dag-body">
          {nodes.length === 0 ? (
            <div className="wb-dag-empty">
              <p className="wb-dag-empty-title">{copy.emptyTitle}</p>
              <p className="wb-dag-empty-hint">{copy.emptyHint}</p>
            </div>
          ) : (
            <div className="wb-dag-list" role="listbox" aria-label={copy.title}>
              {nodes.map((node, index) => {
                const focused = index === focusedIndex;
                return (
                  <div
                    key={node.id}
                    role="option"
                    aria-selected={focused}
                    data-dag-node-id={node.id}
                    data-active={node.active ? "true" : "false"}
                    data-focused={focused ? "true" : "false"}
                    className="wb-dag-node wb-selectable"
                    onClick={() => setFocusedIndex(index)}
                    onDoubleClick={() => void handleSwitch(node)}
                  >
                    <div className="wb-dag-graph-cell">
                      {laneGraphic(node, tree?.maxLane ?? 0)}
                    </div>
                    <div className="wb-dag-node-content">
                      <div className="wb-dag-node-top">
                        <span className="wb-dag-node-snippet" title={node.snippet}>
                          {node.snippet || roleLabel(node.role)}
                        </span>
                        <time className="wb-dag-node-time">{formatShortTime(node.timestamp, locale)}</time>
                      </div>
                      <div className="wb-dag-node-meta">
                        <span className="wb-dag-node-role">{roleLabel(node.role)}</span>
                        {node.active && node.id === tree?.activeLeafId ? (
                          <span className="wb-badge wb-badge--success">{copy.activeBadge}</span>
                        ) : null}
                        {node.modelId ? <span className="wb-badge">{node.modelId}</span> : null}
                        {node.runtimeKind === "local" ? (
                          <span className="wb-badge wb-badge--success">{copy.localBadge}</span>
                        ) : null}
                        {node.branchLabel ? <span className="wb-badge">{node.branchLabel}</span> : null}
                        {node.checkpointId ? (
                          <span className="wb-badge wb-badge--wait" data-checkpoint-badge="true">
                            {copy.checkpointFiles(node.changedFileCount)}
                          </span>
                        ) : null}
                      </div>
                      {focused ? (
                        <div className="wb-dag-node-actions">
                          {node.id !== tree?.activeLeafId ? (
                            <button
                              type="button"
                              className="wb-btn wb-btn--sm wb-btn--primary"
                              disabled={busy !== null}
                              onClick={(event) => {
                                event.stopPropagation();
                                void handleSwitch(node);
                              }}
                            >
                              <span>{busy === "switch" ? copy.switching : copy.switchBranch}</span>
                            </button>
                          ) : null}
                          <button
                            type="button"
                            className="wb-btn wb-btn--sm"
                            disabled={busy !== null}
                            onClick={(event) => {
                              event.stopPropagation();
                              void handleFork(node);
                            }}
                          >
                            <GitFork size={14} strokeWidth={1.75} aria-hidden="true" />
                            <span>{busy === "fork" ? copy.forking : copy.forkHere}</span>
                          </button>
                          {canCompare && node.id !== tree?.activeLeafId ? (
                            <button
                              type="button"
                              className="wb-btn wb-btn--sm"
                              disabled={busy !== null}
                              onClick={(event) => {
                                event.stopPropagation();
                                void handleCompare(node);
                              }}
                            >
                              <GitCompare size={14} strokeWidth={1.75} aria-hidden="true" />
                              <span>{copy.compareToggle}</span>
                            </button>
                          ) : null}
                          {!node.active && node.isLeaf ? (
                            <button
                              type="button"
                              className="wb-btn wb-btn--sm wb-btn--danger"
                              disabled={busy !== null}
                              onClick={(event) => {
                                event.stopPropagation();
                                void handlePrune(node);
                              }}
                            >
                              <Trash2 size={14} strokeWidth={1.75} aria-hidden="true" />
                              <span>{copy.pruneBranch}</span>
                            </button>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {compareResult ? (
            <div className="wb-dag-diff-panel" data-branch-diff-panel="true">
              <div className="wb-dag-diff-head">
                <span className="wb-dag-diff-title">
                  {copy.diffHeader}: {compareResult.left.label} vs {compareResult.right.label}
                </span>
                <span className="wb-dag-diff-stats">
                  {copy.diffStats(compareResult.stats.addedLines, compareResult.stats.removedLines)}
                </span>
              </div>
              {compareResult.stats.addedLines === 0 && compareResult.stats.removedLines === 0 ? (
                <p className="wb-dag-empty-hint">{copy.diffNoChanges}</p>
              ) : (
                <div className="wb-dag-diff-lines">
                  {compareResult.diffLines.map((line, idx) => (
                    <div
                      key={idx}
                      className={`wb-dag-diff-line wb-dag-diff-line--${line.kind}`}
                    >
                      {line.kind === "added" ? "+ " : line.kind === "removed" ? "− " : "  "}
                      {line.text}
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : null}
        </div>

        <footer className="wb-dag-footer">
          <div className="wb-key-hints">
            <span className="wb-key-hint">
              <Keycaps chord="↑" />
              <Keycaps chord="↓" />
              <span>{copy.keyNavigate}</span>
            </span>
            <span className="wb-key-hint">
              <Keycaps chord="←" />
              <Keycaps chord="→" />
              <span>{copy.keySiblings}</span>
            </span>
            <span className="wb-key-hint">
              <Keycaps chord="Enter" />
              <span>{copy.keySwitch}</span>
            </span>
            <span className="wb-key-hint">
              <Keycaps chord="Esc" />
              <span>{copy.keyClose}</span>
            </span>
          </div>
        </footer>
      </section>
    </div>
  );
}

export default BranchDagScrubber;
