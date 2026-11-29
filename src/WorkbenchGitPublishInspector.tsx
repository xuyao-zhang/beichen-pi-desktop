import { useState } from "react";
import { ExternalLink, X } from "lucide-react";
import type { CiWorkflowDraft, GitReviewerModel } from "../electron/git-publish/contracts";
import type { Locale } from "./types";
import type { GitPublishPanelApi } from "./workbenchGitPublishTypes";
import { gitPublishCopy } from "./workbenchGitPublishCopy";
import { WorkbenchGitPublishPanel } from "./WorkbenchGitPublishPanel";
import "./workbenchGitPublish.css";

export interface WorkbenchGitPublishInspectorProps {
  scopeKey: string;
  locale: Locale;
  api: GitPublishPanelApi;
  currentModel?: GitReviewerModel;
  repairModels?: CiWorkflowDraft["models"];
  onOpenWorkflow?(id: string): void | Promise<void>;
}

// Only plain web links without embedded credentials may continue to the app's external-link handler.
function openableLink(value: string) {
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password ? url.href : undefined;
  } catch { return undefined; }
}

export function WorkbenchGitPublishInspector(props: WorkbenchGitPublishInspectorProps) {
  return <ScopedInspector key={props.scopeKey} {...props} />;
}

function ScopedInspector({ scopeKey, locale, api, currentModel, repairModels, onOpenWorkflow }: WorkbenchGitPublishInspectorProps) {
  const copy = gitPublishCopy(locale);
  const [link, setLink] = useState<string>();
  const target = link ? openableLink(link) : undefined;
  return <div className="wb-git-publish-host">
    <WorkbenchGitPublishPanel scopeKey={scopeKey} locale={locale} api={api} currentModel={currentModel} repairModels={repairModels}
      onOpenWorkflow={onOpenWorkflow} onOpenLink={(url) => setLink(url)} />
    {link ? <aside className="wb-git-publish-link-confirm" role="dialog" aria-modal="false" aria-label={copy.linkTitle}>
      <header><strong>{copy.linkTitle}</strong>
        <button type="button" className="wb-icon-btn wb-git-publish-icon" aria-label={copy.dismissLink} title={copy.dismissLink}
          onClick={() => setLink(undefined)}><X size={14} /></button></header>
      <code>{link}</code>
      <small>{target ? copy.linkHint : copy.linkUnsupported}</small>
      <div className="wb-git-publish-actions">
        {target ? <a className="wb-btn wb-btn--primary wb-git-publish-open-link" href={target} target="_blank" rel="noopener noreferrer"
          onClick={() => setLink(undefined)}><ExternalLink size={14} />{copy.openLink}</a> : null}
        <button className="wb-btn" type="button" onClick={() => setLink(undefined)}>{copy.dismissLink}</button>
      </div>
    </aside> : null}
  </div>;
}
