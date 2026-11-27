export type PublicationStatus = "preview" | "applying" | "applied" | "failed" | "uncertain";
export interface PublicationApproval { id: string; fingerprint: string }
export interface PublicationRecord extends PublicationApproval {
  status: PublicationStatus;
  createdAt: number;
  expiresAt: number;
  issue?: string;
}

export interface CommitChange { status: "A" | "M" | "D" | "T" | "R" | "C"; path: string; from?: string }
export interface CommitReceipt { oid: string; tree: string; ref: string }
export interface CommitPreview extends PublicationRecord {
  ref: string;
  head: string | null;
  tree: string;
  changes: CommitChange[];
  author: string;
  message: string;
  receipt?: CommitReceipt;
}

export type GitPushProtocol = "https" | "file";
export interface GitRemote {
  name: string;
  protocol?: GitPushProtocol;
  destination?: string;
  issue?: string;
}
export interface PushProposal { remote: string; targetRef?: string }
export interface PushReceipt {
  commit: string;
  destination: string;
  ref: string;
  result: "created" | "fast-forward" | "up-to-date";
}
export interface PushPreview extends PublicationRecord {
  remote: string;
  sourceRef: string;
  destinationRef: string;
  protocol: GitPushProtocol;
  destination: string;
  commit: string;
  receipt?: PushReceipt;
}
