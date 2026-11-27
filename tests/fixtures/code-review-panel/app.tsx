import { useState } from "react";
import { createRoot } from "react-dom/client";
import { WorkbenchCodeReviewPanel } from "../../../src/WorkbenchCodeReviewPanel";
import type { CodeReviewPanelApi, CodeReviewSource } from "../../../src/workbenchCodeReviewTypes";
import "./style.css";

declare global {
  interface Window {
    fixtureReview: CodeReviewPanelApi & { changeScenario: (scenario: "first" | "second") => Promise<void> };
  }
}

function Fixture() {
  const [scenario, setScenario] = useState<"first" | "second">("first");
  const [anchor, setAnchor] = useState<CodeReviewSource>();
  const api = window.fixtureReview;
  return <>
    <WorkbenchCodeReviewPanel scopeKey={scenario} locale={scenario === "first" ? "en" : "zh"} api={api} models={[]}
      currentModel={{ provider: "fixture", modelId: "offline-reviewer", thinkingLevel: "off" }}
      intent={scenario === "first" ? { requestId: "command-1", mode: "staged", instruction: "Check the regression path" } : undefined}
      onOpenSource={setAnchor} />
    <output hidden aria-label="Source anchor">{anchor ? JSON.stringify(anchor) : ""}</output>
    <button hidden type="button" onClick={async () => { await api.changeScenario("second"); setScenario("second"); setAnchor(undefined); }}>Second session</button>
  </>;
}

createRoot(document.getElementById("root")!).render(<Fixture />);
