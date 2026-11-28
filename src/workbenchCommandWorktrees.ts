import { useEffect, useState } from "react";
import type { LifecycleCheckout } from "./workspaceLifecycleTypes";

type LifecycleList = { listWorktrees(): Promise<LifecycleCheckout[]> };

/**
 * Managed Worktrees offered as command-center checkout entries. The list is read only
 * while the command center is open and is keyed by the workspace scope, so a result
 * that arrives after a session or folder switch is never shown for the new scope.
 */
export function useCommandWorktrees(api: LifecycleList | undefined, open: boolean, scope: string) {
  const [state, setState] = useState<{ scope: string; items: LifecycleCheckout[] } | null>(null);
  useEffect(() => {
    if (!open || !api) return;
    let current = true;
    void api.listWorktrees().then(
      (items) => { if (current) setState({ scope, items }); },
      () => { if (current) setState({ scope, items: [] }); },
    );
    return () => { current = false; };
  }, [api, open, scope]);
  return open && state?.scope === scope ? state.items : [];
}

export interface CheckoutRequest { scope: string; workspaceId: string; nonce: number }
