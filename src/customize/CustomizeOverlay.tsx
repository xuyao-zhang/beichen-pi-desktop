import { lazy, Suspense, useEffect, useRef, type ComponentProps } from "react";
import { X } from "lucide-react";
import CustomizePage from "./CustomizePage.tsx";
import type { EcosystemPanelProps } from "../EcosystemPanel.tsx";
import "./customize.css";

const SkillLibraryPanel = lazy(() => import("../WorkbenchSkillLibraryPanel.tsx").then((module) => ({ default: module.WorkbenchSkillLibraryPanel })));
const EcosystemPanel = lazy(() => import("../EcosystemPanel.tsx").then((module) => ({ default: module.EcosystemPanel })));
const RulesPanel = lazy(() => import("../WorkbenchRulesPanel.tsx").then((module) => ({ default: module.WorkbenchRulesPanel })));

type SkillsApi = ComponentProps<typeof import("../WorkbenchSkillLibraryPanel.tsx").WorkbenchSkillLibraryPanel>["api"];
type RulesApi = ComponentProps<typeof import("../WorkbenchRulesPanel.tsx").WorkbenchRulesPanel>["api"];

/** What the shell knows about the current window; the panels are built here so their code stays out of the entry. */
export interface CustomizeSources {
  skills?: { api: SkillsApi; scopeKey: string };
  mcp?: { api: EcosystemPanelProps["api"]; projectRoot: string };
  instructions?: { api: RulesApi; scopeKey: string };
}

/**
 * Customize as a main-area layer over the conversation, until the shell gives it a sidebar route
 * (the shell's Customize entry can render CustomizePage directly). Esc or the close button returns to the session.
 */
export default function CustomizeOverlay(props: Omit<ComponentProps<typeof CustomizePage>, "panels"> & { onClose: () => void; sources: CustomizeSources }) {
  const { onClose, sources, ...page } = props;
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>("[role=tab][aria-selected=true]")?.focus();
    return () => previous?.focus?.();
  }, []);
  const panels = {
    skills: sources.skills ? <Suspense fallback={null}><SkillLibraryPanel key={sources.skills.scopeKey} api={sources.skills.api} locale={props.locale}
      scopeKey={sources.skills.scopeKey} active /></Suspense> : undefined,
    mcp: sources.mcp ? <Suspense fallback={null}><EcosystemPanel api={sources.mcp.api} locale={props.locale} projectRoot={sources.mcp.projectRoot} /></Suspense> : undefined,
    instructions: sources.instructions ? <Suspense fallback={null}><RulesPanel key={sources.instructions.scopeKey} api={sources.instructions.api}
      locale={props.locale} scopeKey={sources.instructions.scopeKey} /></Suspense> : undefined,
  };
  return (
    <section ref={ref} className="cz-overlay" aria-label={props.locale === "zh" ? "自定义" : "Customize"}
      onKeyDown={(event) => { if (event.key === "Escape" && !event.defaultPrevented) { event.stopPropagation(); onClose(); } }}>
      <button type="button" className="cz-close" aria-label={props.locale === "zh" ? "关闭自定义" : "Close Customize"} onClick={onClose}>
        <X size={16} strokeWidth={1.75} />
      </button>
      <CustomizePage {...page} panels={panels} />
    </section>
  );
}
