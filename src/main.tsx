import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { WorkbenchErrorBoundary } from "./WorkbenchErrorBoundary";
import "./styles.css";
import "./workbench.css";
import "./workbenchTheme.css";
import "./review.css";
import "./browser.css";
import "./mission.css";
import "./permissions.css";
import "./accessibility.css";
// Round 4: Polaris scale tokens, then the shell layer that settles the older stylesheets.
import "./design/tokens.css";
import "./design/shell.css";

const report = (kind: string) => (error: unknown, info?: { componentStack?: string }) =>
  console.error(`[beichen] ${kind}`, error, info?.componentStack ?? "");

createRoot(document.getElementById("root")!, {
  onUncaughtError: report("uncaught render error"),
  onCaughtError: report("render error caught by a boundary"),
  onRecoverableError: report("recoverable render error"),
}).render(
  <StrictMode>
    {/* The last line of defence: a failure outside every panel boundary offers a window reload. */}
    <WorkbenchErrorBoundary scope="window" variant="app">
      <App />
    </WorkbenchErrorBoundary>
  </StrictMode>,
);
