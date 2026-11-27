import type {
  ChecksDraft, ChecksPreview, CiRepairActions, CommitMessagePreview, CommitPreview, GitRemote, GitReviewerModel, PublicationApproval,
  PublicationHistory, PullRequestDraft, PullRequestPreview, PushPreview, PushProposal,
} from "../electron/git-publish/contracts";

interface PublicationActions<Input, Preview> {
  preview(input: Input): Promise<Preview>;
  confirm(input: PublicationApproval): Promise<Preview>;
  details(input: { id: string }): Promise<Preview>;
}

export interface GitPublishPanelApi {
  remotes(): Promise<GitRemote[]>;
  history(): Promise<PublicationHistory[]>;
  commit: PublicationActions<{ message: string }, CommitPreview>;
  push: PublicationActions<PushProposal, PushPreview>;
  pullRequest: PublicationActions<PullRequestDraft, PullRequestPreview>;
  checks: PublicationActions<ChecksDraft, ChecksPreview>;
  message?: PublicationActions<{ selection: GitReviewerModel }, CommitMessagePreview> & {
    cancel(input: { id: string }): Promise<CommitMessagePreview>;
  };
  ci?: CiRepairActions;
  onChange?(callback: () => void): () => void;
}
