import { useState } from "react";
import { createRoot } from "react-dom/client";
import { WorkbenchGitPublishPanel } from "../../../src/WorkbenchGitPublishPanel";
import type { GitPublishPanelApi } from "../../../src/workbenchGitPublishTypes";
import "./theme.css";

declare global {
  interface Window { fixtureGit: GitPublishPanelApi & { secondSession(): Promise<void> } }
}

function Fixture() {
  const [second, setSecond] = useState(false);
  const [link, setLink] = useState("");
  return <>
    <WorkbenchGitPublishPanel scopeKey={second ? "second" : "initial"} locale={second ? "zh" : "en"}
      api={window.fixtureGit} currentModel={{ provider: "git-fixture", modelId: "office-review", thinkingLevel: "off" }}
      onOpenLink={setLink} onOpenWorkflow={setLink} />
    <output hidden>{link}</output>
    <button hidden type="button" onClick={async () => { await window.fixtureGit.secondSession(); setSecond(true); setLink(""); }}>Second session</button>
  </>;
}

createRoot(document.getElementById("root")!).render(<Fixture />);
