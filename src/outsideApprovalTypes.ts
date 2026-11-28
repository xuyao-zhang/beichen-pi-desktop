export type OutsideAction = "read" | "update";
export type OutsideDecision = "once" | "project" | "deny";
export type OutsideApprovalRequest = {
  id: string;
  action: OutsideAction;
  file: string;
  state: "pending" | "running" | "completed" | "cancelled" | "denied" | "expired" | "failed" | "recovery-required";
  expiresAt: number;
  size: number;
  expectedSha?: string;
  proposedSha?: string;
  proposedSize?: number;
};
export type OutsideGrant = { id: string; action: OutsideAction; file: string; approvedAt: number };
export type OutsideAudit = {
  id: string;
  action: OutsideAction;
  file: string;
  state: string;
  at: number;
  authorization?: "once" | "project" | "saved-project";
  sha?: string;
  reason?: string;
};
export type OutsideApprovalView = {
  pending: OutsideApprovalRequest[];
  grants: OutsideGrant[];
  audit: OutsideAudit[];
  recovery: { id: string; state: string; file: string }[];
  updateAvailable: boolean;
  /** Stop was requested; decisions are refused until the cards are settled. */
  stopping?: boolean;
};
export type OutsideApprovalApi = {
  view(): Promise<OutsideApprovalView>;
  decide(input: { id: string; decision: OutsideDecision }): Promise<OutsideApprovalRequest>;
  cancel(input: { id: string }): Promise<void>;
  revoke(input: { id: string }): Promise<boolean>;
  recover(input: { id: string }): Promise<boolean>;
  onChanged(listener: () => void): () => void;
};
