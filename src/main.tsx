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

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {/* The last line of defence: a failure outside every panel boundary offers a window reload. */}
    <WorkbenchErrorBoundary locale={navigator.language.toLowerCase().startsWith("zh") ? "zh" : "en"} window>
      <App />
    </WorkbenchErrorBoundary>
  </StrictMode>,
);
