import { useEffect, useState } from "react";
import { Compass, Cpu, GitCompare, History, ListChecks, Swords } from "lucide-react";
import type { Locale, WorkbenchSession } from "../types";
import { formatRelativeTime, getWelcomeStudioCopy } from "./welcomeStudioCopy";
import "./welcomeStudio.css";

export interface WelcomeStudioCanvasProps {
  locale: Locale;
  cwd: string;
  branch?: string;
  modelReady: boolean;
  onOpenSettings: (tab: string) => void;
  onPrompt: (text: string) => void;
}

function readComposerHasDraft(): boolean {
  const textarea = document.querySelector<HTMLTextAreaElement>(".composer textarea");
  return Boolean(textarea && textarea.value.trim().length > 0);
}

function workspaceBasename(cwd: string): string {
  const trimmed = cwd.replace(/[\\/]+$/, "");
  const parts = trimmed.split(/[\\/]/);
  return parts[parts.length - 1] || trimmed;
}

export function WelcomeStudioCanvas({
  locale,
  cwd,
  branch,
  modelReady,
  onOpenSettings,
  onPrompt,
}: WelcomeStudioCanvasProps) {
  const copy = getWelcomeStudioCopy(locale);
  const [hasDraft, setHasDraft] = useState<boolean>(readComposerHasDraft);
  const [dirtyCount, setDirtyCount] = useState<number>(0);
  const [liveBranch, setLiveBranch] = useState<string>(branch || "");
  const [memoryCount, setMemoryCount] = useState<number>(0);
  const [privacyMode, setPrivacyMode] = useState<"air-gapped" | "hybrid" | "cloud">("cloud");
  const [recentSessions, setRecentSessions] = useState<WorkbenchSession[]>([]);

  // Vanish instantaneously on the very first keystroke in the composer.
  useEffect(() => {
    const syncDraft = () => setHasDraft(readComposerHasDraft());
    const onInput = (event: Event) => {
      const target = event.target as HTMLElement | null;
      if (target && target.tagName === "TEXTAREA" && target.closest(".composer")) {
        setHasDraft((target as HTMLTextAreaElement).value.trim().length > 0);
      }
    };
    syncDraft();
    document.addEventListener("input", onInput, true);
    return () => document.removeEventListener("input", onInput, true);
  }, []);

  // Load live workspace readiness (git dirty count, project memories, privacy/local mode, recent sessions).
  useEffect(() => {
    let alive = true;
    setLiveBranch(branch || "");

    const changesPromise = window.beichen?.listWorkbenchChanges?.().catch(() => null) ?? Promise.resolve(null);
    const memoryPromise = window.beichen?.memory?.list?.({ scope: "project", limit: 1 }).catch(() => null) ?? Promise.resolve(null);
    const sessionsPromise = window.beichen?.listWorkbenchSessions?.({ includeArchived: false }).catch(() => []) ?? Promise.resolve([]);
    const privacyPromise = window.beichen?.localCompute?.getPrivacyMode?.().catch(() => "cloud" as const) ?? Promise.resolve("cloud" as const);

    void Promise.all([changesPromise, memoryPromise, sessionsPromise, privacyPromise]).then(
      ([changes, memory, sessions, mode]) => {
        if (!alive) return;
        if (changes && typeof changes === "object") {
          const typed = changes as { entries?: unknown[]; totals?: { files?: number }; branch?: string | null };
          const total = typeof typed.totals?.files === "number"
            ? typed.totals.files
            : (Array.isArray(typed.entries) ? typed.entries.length : 0);
          setDirtyCount(total);
          if (typed.branch && !branch) setLiveBranch(typed.branch);
        }
        if (memory && typeof memory === "object" && memory.stats) {
          setMemoryCount(memory.stats.projectCount ?? memory.stats.total ?? 0);
        }
        if (mode === "air-gapped" || mode === "hybrid" || mode === "cloud") {
          setPrivacyMode(mode);
        }
        if (Array.isArray(sessions)) {
          const sameCwd = sessions.filter(
            (s) => s && !s.archived && s.title && (!cwd || s.cwd?.toLowerCase() === cwd.toLowerCase()),
          );
          const picks = (sameCwd.length ? sameCwd : sessions.filter((s) => s && !s.archived && s.title)).slice(0, 2);
          setRecentSessions(picks);
        }
      },
    );

    return () => { alive = false; };
  }, [branch, cwd]);

  if (hasDraft) return null;

  const modelBadge = !modelReady
    ? copy.modelUnconfigured
    : privacyMode === "air-gapped"
      ? copy.modelReadyAirGap
      : privacyMode === "hybrid"
        ? copy.modelReadyLocal
        : copy.modelReadyCloud;

  const readinessParts = [
    [workspaceBasename(cwd), liveBranch].filter(Boolean).join(" › "),
    dirtyCount > 0 ? copy.dirtyChanges(dirtyCount) : copy.cleanTree,
    modelBadge,
    memoryCount > 0 ? copy.memoryCount(memoryCount) : "",
  ].filter(Boolean);

  const openReadiness = () => {
    if (!modelReady) {
      onOpenSettings("models");
      return;
    }
    if (privacyMode === "air-gapped" || privacyMode === "hybrid") {
      window.dispatchEvent(new CustomEvent("beichen:wave4-command", { detail: { action: "compute-hud", open: true } }));
      return;
    }
    onOpenSettings("models");
  };

  const openArenaOrSettings = () => {
    if (!modelReady) {
      onOpenSettings("models");
      return;
    }
    window.dispatchEvent(new CustomEvent("beichen:wave4-command", { detail: { action: "arena", open: true } }));
  };

  const resumeSession = (session: WorkbenchSession) => {
    if (window.beichen?.switchWorkbenchSession) {
      void window.beichen.switchWorkbenchSession(session.id).catch(() => undefined);
    } else if (session.path) {
      void window.beichen?.switchSession?.(session.path).catch(() => undefined);
    }
  };

  return (
    <section
      className="wb-welcome-studio"
      aria-label={copy.canvasLabel}
      data-testid="welcome-studio-canvas"
    >
      <button
        type="button"
        className="wb-welcome-readiness"
        data-state={modelReady ? "ready" : "warn"}
        data-testid="welcome-readiness-pill"
        onClick={openReadiness}
      >
        <span className="wb-welcome-readiness-dot" aria-hidden="true" />
        <span className="wb-welcome-readiness-text">{readinessParts.join(" · ")}</span>
      </button>

      <div className="wb-welcome-cards" data-testid="welcome-quick-cards">
        <button
          type="button"
          className="wb-welcome-card"
          data-testid="welcome-card-git"
          onClick={() => onPrompt(dirtyCount > 0 ? copy.cardReviewDirtyPrompt : copy.cardMapRepoPrompt)}
        >
          <span className="wb-welcome-card-head">
            {dirtyCount > 0 ? <GitCompare size={14} strokeWidth={1.75} aria-hidden="true" /> : <Compass size={14} strokeWidth={1.75} aria-hidden="true" />}
            <span className="wb-welcome-card-title">
              {dirtyCount > 0 ? copy.cardReviewDirtyTitle(dirtyCount) : copy.cardMapRepoTitle}
            </span>
          </span>
          <p className="wb-welcome-card-caption">
            {dirtyCount > 0 ? copy.cardReviewDirtyCaption : copy.cardMapRepoCaption}
          </p>
        </button>

        <button
          type="button"
          className="wb-welcome-card"
          data-testid="welcome-card-plan"
          onClick={() => onPrompt(copy.cardPlanPrompt)}
        >
          <span className="wb-welcome-card-head">
            <ListChecks size={14} strokeWidth={1.75} aria-hidden="true" />
            <span className="wb-welcome-card-title">{copy.cardPlanTitle}</span>
          </span>
          <p className="wb-welcome-card-caption">{copy.cardPlanCaption}</p>
        </button>

        <button
          type="button"
          className="wb-welcome-card"
          data-testid="welcome-card-arena"
          onClick={openArenaOrSettings}
        >
          <span className="wb-welcome-card-head">
            {modelReady ? <Swords size={14} strokeWidth={1.75} aria-hidden="true" /> : <Cpu size={14} strokeWidth={1.75} aria-hidden="true" />}
            <span className="wb-welcome-card-title">{modelReady ? copy.cardArenaTitle : copy.cardConnectTitle}</span>
          </span>
          <p className="wb-welcome-card-caption">{modelReady ? copy.cardArenaCaption : copy.cardConnectCaption}</p>
        </button>
      </div>

      {recentSessions.length > 0 ? (
        <div className="wb-welcome-recent" data-testid="welcome-recent-bar">
          <History size={13} strokeWidth={1.75} aria-hidden="true" />
          <span className="wb-welcome-recent-label">{copy.recentHeading}</span>
          {recentSessions.map((session) => (
            <button
              key={session.id}
              type="button"
              className="wb-welcome-recent-link"
              title={session.title}
              onClick={() => resumeSession(session)}
            >
              <span className="wb-welcome-recent-title">{session.title}</span>
              {session.updatedAt ? (
                <span className="wb-welcome-recent-time">{formatRelativeTime(session.updatedAt, locale)}</span>
              ) : null}
            </button>
          ))}
        </div>
      ) : null}
    </section>
  );
}

export default WelcomeStudioCanvas;
