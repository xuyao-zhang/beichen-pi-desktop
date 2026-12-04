import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { GitBranch } from "lucide-react";
import type { Locale } from "../types";
import { branchDagCopy, type BranchDagTreeView } from "./branchDagCopy";
import { BranchDagRail } from "./BranchDagRail";
import "./branchDag.css";

export interface BranchDagPillProps {
  locale: Locale;
  onOpen?: () => void;
}

/**
 * Title Bar branch indicator + right-edge SVG branch rail portal.
 * Calm Progressive Disclosure (#76): returns null on linear 1-branch sessions with 0 checkpoints!
 */
export function BranchDagPill({ locale, onOpen }: BranchDagPillProps) {
  const [tree, setTree] = useState<BranchDagTreeView | null>(null);
  const [railHost, setRailHost] = useState<Element | null>(null);
  const refreshTimer = useRef<number | null>(null);

  const loadTree = useCallback(() => {
    const api = window.beichen?.branchDag;
    if (!api) return;
    void api.inspectTree().then((raw) => {
      if (raw && typeof raw === "object") {
        setTree(raw as unknown as BranchDagTreeView);
      }
    }).catch(() => undefined);
  }, []);

  const scheduleRefresh = useCallback(() => {
    if (refreshTimer.current !== null) return;
    refreshTimer.current = window.setTimeout(() => {
      refreshTimer.current = null;
      loadTree();
    }, 120);
  }, [loadTree]);

  useEffect(() => {
    loadTree();
    const stopDag = window.beichen?.branchDag?.onChanged(() => scheduleRefresh());
    const stopArena = window.beichen?.arena?.onEvent((event) => {
      if (event?.type === "winner_picked") scheduleRefresh();
    });
    const stopPi = window.beichen?.onPiEvent?.((payload) => {
      const type = payload?.type;
      if (type === "agent_settled" || type === "turn_end" || type === "session_start") {
        scheduleRefresh();
      }
    });
    return () => {
      stopDag?.();
      stopArena?.();
      stopPi?.();
      if (refreshTimer.current !== null) {
        window.clearTimeout(refreshTimer.current);
        refreshTimer.current = null;
      }
    };
  }, [loadTree, scheduleRefresh]);

  useEffect(() => {
    if (!tree || tree.branchCount < 2) {
      setRailHost(null);
      return;
    }
    const host = document.querySelector(".wb-conversation");
    setRailHost(host);
  }, [tree]);

  // Tier 0 Calm Progressive Disclosure: linear 1-branch sessions with 0 checkpoints render ZERO chrome.
  if (!tree || tree.linear || (tree.branchCount <= 1 && tree.checkpointCount === 0)) {
    return null;
  }

  const copy = branchDagCopy(locale);
  const labelText = tree.branchCount >= 2
    ? copy.pillBranches(tree.branchCount)
    : copy.pillCheckpoints(tree.checkpointCount);

  const handleOpen = () => {
    if (onOpen) onOpen();
    else window.dispatchEvent(new CustomEvent("beichen:wave4-command", { detail: { action: "branch-dag" } }));
  };

  return (
    <>
      <button
        type="button"
        className="wb-branch-pill"
        data-branch-dag-pill="true"
        data-branch-count={String(tree.branchCount)}
        data-checkpoint-count={String(tree.checkpointCount)}
        aria-label={copy.pillLabel(tree.branchCount, tree.checkpointCount)}
        title={copy.pillLabel(tree.branchCount, tree.checkpointCount)}
        onClick={handleOpen}
      >
        <GitBranch size={14} strokeWidth={1.75} aria-hidden="true" />
        <span>{labelText}</span>
      </button>
      {railHost && tree.branchCount >= 2
        ? createPortal(<BranchDagRail tree={tree} locale={locale} onOpen={handleOpen} />, railHost)
        : null}
    </>
  );
}

export default BranchDagPill;
