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

// Native menus (the text context menu) follow the interface language, not the Windows one.
void import("./settings/usePreferences").then(({ getPreferences, subscribePreferences }) => {
  let reported = "";
  const reportLocale = () => {
    const locale = getPreferences()["general.locale"];
    if (locale !== reported) { reported = locale; void window.beichen?.setUiLocale?.(locale)?.catch(() => undefined); }
  };
  reportLocale();
  subscribePreferences(reportLocale);
});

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
