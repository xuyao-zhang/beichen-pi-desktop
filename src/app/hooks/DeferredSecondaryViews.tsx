import { lazy, Suspense, type ComponentType, type ReactNode, type RefObject } from "react";
import {
  DeferredAgentStudioPanel, DeferredCustomizePage, DeferredMemoryPanel, DeferredMissionControl, deferredUiCopy,
} from "../deferredUi";
import type { CustomizeTab } from "../../customize/CustomizePage";
import type { ArtifactMetadata } from "../../../electron/artifacts/contracts";
import type { WorkflowCommand } from "../../../electron/workflows/contracts";
import type { WorkbenchText } from "../../workbenchCopy";
import type { Locale, ModelInfo, PiCommandInfo, WindowConfig } from "../../types";
import type { WorkbenchPane, WorkbenchView } from "../../workbenchState";
import { useVisitedInspector } from "./appHelpers";

const lazyExport = <M, K extends keyof M>(load: () => Promise<M>, key: K) =>
  lazy(() => load().then((module) => ({ default: module[key] as Extract<M[K], ComponentType<any>> })));

const DeferredMissions = lazyExport(() => import("../../WorkbenchMissions"), "WorkbenchMissions");
const DeferredAutomationPanel = lazyExport(() => import("../../AutomationPanel"), "AutomationPanel");
const DeferredWorkflowPanel = lazyExport(() => import("../../WorkbenchWorkflowPanel"), "WorkbenchWorkflowPanel");
const DeferredRulesPanel = lazyExport(() => import("../../WorkbenchRulesPanel"), "WorkbenchRulesPanel");
const DeferredSkillLibraryPanel = lazyExport(() => import("../../WorkbenchSkillLibraryPanel"), "WorkbenchSkillLibraryPanel");
const DeferredEcosystemPanel = lazyExport(() => import("../../EcosystemPanel"), "EcosystemPanel");

export function DeferredSecondaryViews({
  locale,
  wb,
  shell,
  config,
  maxPane,
  indexScope,
  indexScopeRef,
  rulesScope,
  missionVisible,
  automationVisible,
  workflowVisible,
  customizeVisible,
  mountCustomize,
  customizeTab,
  setCustomizeTab,
  agentTabs,
  setView,
  taskData,
  openMissionTask,
  workflowApi,
  automationApi,
  missionPlansAvailable,
  engineModels,
  thinkingOptions,
  currentModelSelection,
  workflowPlans,
  workflowIntent,
  workflowFocus,
  setWorkflowFocus,
  commands,
  setInput,
  focusComposer,
  workbenchRules,
  skillLibraryApi,
  ecosystemApi,
  memoryApi,
  agentStudioApi,
  busy,
  restartWith,
}: {
  locale: Locale;
  wb: WorkbenchText;
  shell: {
    agents: string;
    agentsDescription: Record<"mission" | "workflow" | "automation", string>;
    customizeTitle: string;
  };
  config: WindowConfig;
  maxPane: WorkbenchPane | null;
  indexScope: string;
  indexScopeRef: RefObject<string>;
  rulesScope: string;
  missionVisible: boolean;
  automationVisible: boolean;
  workflowVisible: boolean;
  customizeVisible: boolean;
  mountCustomize: boolean;
  customizeTab: CustomizeTab;
  setCustomizeTab: (tab: CustomizeTab) => void;
  agentTabs: Array<{ id: "mission" | "workflow" | "automation"; label: string }>;
  setView: (view: WorkbenchView) => void;
  taskData: { tasks: any[]; loading: boolean; error: string; refresh: () => void };
  openMissionTask: (taskId: string) => Promise<void>;
  workflowApi?: typeof window.beichen.workflows;
  automationApi?: typeof window.beichen.automations;
  missionPlansAvailable: boolean;
  engineModels: ModelInfo[];
  thinkingOptions: string[];
  currentModelSelection?: { provider: string; modelId: string; thinkingLevel: string };
  workflowPlans?: { scope: string; items: ArtifactMetadata<"plan">[] };
  workflowIntent?: { scope: string; request: WorkflowCommand & { requestId: string } };
  workflowFocus?: { scope: string; request: { id: string; requestId: string } };
  setWorkflowFocus: (next: { scope: string; request: { id: string; requestId: string } } | undefined) => void;
  commands: PiCommandInfo[];
  setInput: (next: string | ((input: string) => string)) => void;
  focusComposer: () => void;
  workbenchRules?: typeof window.beichen.rules;
  skillLibraryApi?: typeof window.beichen.skills;
  ecosystemApi?: typeof window.beichen.ecosystem;
  memoryApi?: typeof window.beichen.memory;
  agentStudioApi?: typeof window.beichen.agentStudio;
  busy: boolean;
  restartWith: (patch: Partial<WindowConfig>, options?: { background?: boolean }) => Promise<boolean>;
}) {
  const skillLibraryVisible = Boolean(skillLibraryApi && customizeVisible && customizeTab === "skills");
  const mountSkillLibrary = useVisitedInspector(skillLibraryVisible, indexScope);
  const mountRules = Boolean(workbenchRules && customizeVisible && (customizeTab === "rules" || customizeTab === "instructions"));
  const mountEcosystem = Boolean(ecosystemApi && customizeVisible && customizeTab === "mcp");
  const mountMemory = Boolean(memoryApi && customizeVisible && customizeTab === "memory");
  const mountAgents = Boolean(agentStudioApi && customizeVisible && customizeTab === "agents");

  const agentsHeader = (current: "mission" | "workflow" | "automation") => <header className="shell-agents-tabs">
    <p>{shell.agentsDescription[current]}</p>
    <div className="wb-tabs" role="tablist" aria-label={shell.agents}>
      {agentTabs.map((tab) => <button key={tab.id} type="button" role="tab" className="wb-tab" aria-selected={tab.id === current}
        tabIndex={tab.id === current ? 0 : -1} data-agents-tab={tab.id} onClick={() => setView(tab.id)}
        onKeyDown={(event) => {
          const index = agentTabs.findIndex((item) => item.id === tab.id);
          const next = event.key === "ArrowRight" ? agentTabs[(index + 1) % agentTabs.length] : event.key === "ArrowLeft" ? agentTabs[(index + agentTabs.length - 1) % agentTabs.length] : undefined;
          if (!next) return;
          event.preventDefault();
          setView(next.id);
          window.requestAnimationFrame(() => document.querySelector<HTMLButtonElement>(`[data-agents-tab="${next.id}"]`)?.focus());
        }}>{tab.label}</button>)}
    </div>
  </header>;

  const customizePanels: Partial<Record<"agents" | "skills" | "mcp" | "rules" | "commands" | "memory", ReactNode>> = {
    ...(agentStudioApi ? { agents: mountAgents ? <Suspense fallback={null}>
      <DeferredAgentStudioPanel key={indexScope} locale={locale} cwd={config.cwd} />
    </Suspense> : null } : {}),
    ...(workbenchRules ? { rules: mountRules ? <Suspense fallback={null}>
      <DeferredRulesPanel key={rulesScope} api={workbenchRules} locale={locale} scopeKey={rulesScope} />
    </Suspense> : null } : {}),
    ...(skillLibraryApi ? { skills: mountSkillLibrary ? <Suspense fallback={null}>
      <DeferredSkillLibraryPanel key={indexScope} api={skillLibraryApi} locale={locale} scopeKey={indexScope} active={skillLibraryVisible} />
    </Suspense> : null } : {}),
    ...(ecosystemApi ? { mcp: mountEcosystem ? <Suspense fallback={null}>
      <DeferredEcosystemPanel api={ecosystemApi} locale={locale} projectRoot={config.cwd}
        onOpenProject={async (selected) => {
          if (busy) throw new Error("ecosystem_unavailable");
          const { projectRoot } = await ecosystemApi.resolveProject(selected);
          if (indexScopeRef.current !== indexScope || !await restartWith({ cwd: projectRoot })) throw new Error("ecosystem_unavailable");
        }} />
    </Suspense> : null } : {}),
    ...(memoryApi ? { memory: mountMemory ? <Suspense fallback={null}>
      <DeferredMemoryPanel key={indexScope} locale={locale} cwd={config.cwd} placement="customize" />
    </Suspense> : null } : {}),
  };

  return <>
    {missionVisible && (!maxPane || maxPane === "conversation") ? (
      <main className="wb-mission-shell wb-pane shell-page-host" data-workbench-pane="conversation" aria-label={shell.agents}>
        {agentsHeader("mission")}
        <Suspense fallback={<p className="wb-empty" role="status">{deferredUiCopy(locale).missionControl}</p>}>
          <DeferredMissionControl text={wb} locale={locale} tasks={taskData.tasks} loading={taskData.loading} error={taskData.error}
            onRetry={taskData.refresh}
            onOpen={openMissionTask} cwd={config.cwd}
            onOpenWorkflow={workflowApi ? (id) => { setWorkflowFocus({ scope: indexScope, request: { id, requestId: crypto.randomUUID() } }); setView("workflow"); } : undefined}
            onOpenAutomation={automationApi ? () => setView("automation") : undefined}
            planPanel={missionPlansAvailable ? <Suspense fallback={null}><DeferredMissions cwd={config.cwd} locale={locale} models={engineModels}
              allowedLevels={thinkingOptions} onOpenTask={openMissionTask}
              currentModel={currentModelSelection} /></Suspense> : undefined}
          />
        </Suspense>
      </main>
    ) : null}
    {automationVisible && automationApi && (!maxPane || maxPane === "conversation") ? (
      <main className="wb-mission-shell wb-pane shell-page-host" data-workbench-pane="conversation" aria-label={shell.agents}>
        {agentsHeader("automation")}
        <Suspense fallback={<p className="wb-empty" role="status">{locale === "zh" ? "正在读取自动化…" : "Loading automations…"}</p>}>
          <DeferredAutomationPanel api={automationApi} projectRoot={config.cwd} locale={locale} models={engineModels}
            allowedThinkingLevels={thinkingOptions} currentModel={currentModelSelection} />
        </Suspense>
      </main>
    ) : null}
    {workflowVisible && workflowApi && (!maxPane || maxPane === "conversation") ? (
      <main className="wb-mission-shell wb-pane shell-page-host" data-workbench-pane="conversation" aria-label={shell.agents}>
        {agentsHeader("workflow")}
        <Suspense fallback={<p className="wb-empty" role="status">{locale === "zh" ? "正在读取工作流…" : "Loading workflows…"}</p>}>
          <DeferredWorkflowPanel api={workflowApi} projectRoot={config.cwd} locale={locale} models={engineModels}
            allowedThinkingLevels={thinkingOptions} currentModel={currentModelSelection}
            planArtifacts={workflowPlans?.scope === indexScope ? workflowPlans.items : undefined}
            intent={workflowIntent?.scope === indexScope ? workflowIntent.request : undefined}
            focus={workflowFocus?.scope === indexScope ? workflowFocus.request : undefined} />
        </Suspense>
      </main>
    ) : null}
    {mountCustomize ? (
      <main className="wb-mission-shell wb-pane shell-page-host wb-customize-shell" data-workbench-pane="conversation" hidden={!customizeVisible}
        aria-label={shell.customizeTitle}>
        <Suspense fallback={<p className="wb-empty" role="status">{deferredUiCopy(locale).dialog}</p>}>
          <DeferredCustomizePage locale={locale} tab={customizeTab} onTab={setCustomizeTab} panels={customizePanels} commands={commands}
            onInsert={(text) => { setInput(text); focusComposer(); }}
            counts={{ commands: commands.length }} />
        </Suspense>
      </main>
    ) : null}
  </>;
}
