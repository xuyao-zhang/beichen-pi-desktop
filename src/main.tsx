import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./styles.css";
import "./workbench.css";
import "./workbenchTheme.css";
import "./review.css";
import "./browser.css";
import "./mission.css";
import "./permissions.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
