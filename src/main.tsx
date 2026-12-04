import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { WorkbenchErrorBoundary } from "./WorkbenchErrorBoundary";

const QuickChatWindow = lazy(() => import("./ambient/QuickChatWindow"));
const isQuickChatMode = new URLSearchParams(window.location.search).get("mode") === "quick-chat";
import { appearanceAttributes, readStoredPreferences } from "./settings/preferences.ts";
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
// Round 5: the control kit (buttons, switch, keycaps, tabs, segmented, badges, menus, rows, selection mark). Loaded last.
import "./design/controls.css";

// r4-settings: the first frame is final. Before React mounts, the root gets the resolved appearance (fonts, sizes,
// density, motion, accent and the canvas colour), read synchronously from the preferences in localStorage.
try {
  const media = (query: string) => window.matchMedia?.(query).matches ?? false;
  const attributes = appearanceAttributes(readStoredPreferences(), media("(prefers-color-scheme: dark)"), media("(prefers-reduced-motion: reduce)"));
  const root = document.documentElement;
  for (const [name, value] of Object.entries(attributes.style)) root.style.setProperty(name, String(value));
  for (const [name, value] of Object.entries(attributes)) if (name.startsWith("data-")) root.setAttribute(name, String(value));
  const dark = attributes["data-theme-dark"] === "true";
  root.style.colorScheme = dark ? "dark" : "light";
  root.style.backgroundColor = (attributes.style as Record<string, string>)["--wb-canvas"] ?? (dark ? "#1c1c1b" : "#faf9f7");
} catch { /* The shell applies the same attributes once it renders. */ }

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
      {isQuickChatMode ? <Suspense fallback={null}><QuickChatWindow /></Suspense> : <App />}
    </WorkbenchErrorBoundary>
  </StrictMode>,
);
