import { useCallback, useEffect, useRef, useState } from "react";
import { PaneSelect } from "./design/MenuSelect";
import { Camera, Circle, CircleStop, ExternalLink, Globe, Monitor, MousePointer2, Play, X } from "lucide-react";
import { WorkbenchIconButton } from "./WorkbenchControls";
import { browserText } from "./browserCopy";
import type { BrowserArtifactDetails, BrowserPreviewState, BrowserRecordedStep, BrowserVerificationArtifact, PreviewViewport } from "./browserTypes";
import type { Locale } from "./types";
import { DOCK_LAYOUT_EVENT, workbenchOverlayActive } from "./workbench-dock/dockEvents";
import { WorkbenchDevServerPicker } from "./WorkbenchDevServerPicker";

const VIEWPORTS: PreviewViewport[] = [
  { width: 360, height: 640 },
  { width: 768, height: 640 },
  { width: 1024, height: 720 },
  { width: 1280, height: 800 },
];

function sameOrigin(input: string, origin: string) {
  try {
    return new URL(input).origin === origin;
  } catch {
    return false;
  }
}

function viewportLabel(viewport: PreviewViewport) {
  return `${viewport.width} × ${viewport.height}`;
}

export function describeBrowserStep(step: BrowserRecordedStep) {
  switch (step.type) {
    case "click":
    case "input": return step.selector;
    case "navigate": return step.path;
    case "viewport": return viewportLabel(step);
    case "scroll": return `${step.x}, ${step.y}`;
    case "screenshot": return "";
  }
}

function usePreviewBounds(host: React.RefObject<HTMLDivElement | null>, id: string | undefined, visible: boolean) {
  useEffect(() => {
    const setBounds = window.beichen.setWorkbenchPreviewBounds;
    const element = host.current;
    if (!id || !setBounds || !element) return;
    if (!visible) {
      void setBounds({ visible: false }).catch(() => undefined);
      return;
    }
    let frame = 0;
    let previous = "";
    const update = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        const rect = element.getBoundingClientRect();
        const container = element.closest(".wb-review-surface")?.getBoundingClientRect();
        const x = Math.max(0, Math.round(rect.x), Math.round(container?.left ?? 0));
        const y = Math.max(0, Math.round(rect.y), Math.round(container?.top ?? 0));
        const width = Math.min(window.innerWidth, Math.round(rect.right), Math.round(container?.right ?? window.innerWidth)) - x;
        const height = Math.min(window.innerHeight, Math.round(rect.bottom), Math.round(container?.bottom ?? window.innerHeight)) - y;
        const covered = workbenchOverlayActive();
        const bounds = { x, y, width, height, visible: !covered && width >= 40 && height >= 40 };
        const key = JSON.stringify(bounds);
        if (key !== previous) {
          previous = key;
          void setBounds(bounds).catch(() => undefined);
        }
      });
    };
    const resize = new ResizeObserver(update);
    resize.observe(element);
    const overlay = new MutationObserver(update);
    overlay.observe(document.body, { attributes: true, attributeFilter: ["open", "data-workbench-overlay", "data-dock-dragging"], subtree: true });
    window.addEventListener("resize", update);
    window.addEventListener(DOCK_LAYOUT_EVENT, update);
    document.addEventListener("scroll", update, true);
    update();
    return () => {
      window.cancelAnimationFrame(frame);
      resize.disconnect();
      overlay.disconnect();
      window.removeEventListener("resize", update);
      window.removeEventListener(DOCK_LAYOUT_EVENT, update);
      document.removeEventListener("scroll", update, true);
      void setBounds({ visible: false }).catch(() => undefined);
    };
  }, [host, id, visible]);
}

export function WorkbenchBrowser({ active, covered, cwd, sessionId, locale }: {
  active: boolean;
  covered: boolean;
  cwd: string;
  sessionId?: string;
  locale: Locale;
}) {
  const text = browserText(locale);
  const [address, setAddress] = useState("");
  const [state, setState] = useState<BrowserPreviewState | null>(null);
  const [artifacts, setArtifacts] = useState<BrowserVerificationArtifact[]>([]);
  const [inspected, setInspected] = useState<BrowserArtifactDetails | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const host = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const latestRequest = useRef(0);
  const clock = new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short" });
  const currentOrigin = Boolean(state && sameOrigin(address, state.origin));
  const controls = state?.recordingAvailable && !state.loading;

  const refresh = useCallback(async () => {
    const request = ++latestRequest.current;
    const current = await window.beichen.getWorkbenchPreview?.();
    if (request !== latestRequest.current) return;
    setState(current ?? null);
    if (current?.url && document.activeElement !== field.current) setAddress(current.url);
  }, []);
  const refreshArtifacts = useCallback(async () => {
    setArtifacts(await window.beichen.listWorkbenchBrowserArtifacts?.() ?? []);
  }, []);

  useEffect(() => {
    setState(null);
    setArtifacts([]);
    setInspected(null);
    setAddress("");
    return () => {
      latestRequest.current += 1;
      void window.beichen.closeWorkbenchPreview?.().catch(() => undefined);
    };
  }, [cwd]);

  useEffect(() => {
    if (!active) return;
    const follow = () => { void refresh().catch((failure: Error) => setError(failure.message)); };
    const unsubscribe = window.beichen.onWorkbenchPreviewChanged?.(follow);
    follow();
    void refreshArtifacts().catch((failure: Error) => setError(failure.message));
    return () => { unsubscribe?.(); };
  }, [active, cwd, sessionId, refresh, refreshArtifacts]);

  usePreviewBounds(host, state?.id, active && !covered);

  const run = async (operation: () => Promise<unknown> | undefined, withArtifacts = false) => {
    if (pending) return;
    setPending(true);
    setError("");
    try {
      await operation();
      if (withArtifacts) await refreshArtifacts();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setPending(false);
      await refresh().catch(() => undefined);
    }
  };
  const open = () => {
    const url = address.trim();
    if (!url || state?.replay || (state?.recording && !currentOrigin)) return;
    void run(() => currentOrigin ? window.beichen.navigateWorkbenchPreview?.({ url }) : window.beichen.openWorkbenchPreview?.({ url }));
  };
  const fit = () => {
    const rect = host.current?.getBoundingClientRect();
    if (!rect) return;
    const width = Math.round(Math.max(240, Math.min(1440, rect.width)));
    const height = Math.round(Math.max(180, Math.min(1000, rect.height)));
    void run(() => window.beichen.setWorkbenchPreviewViewport?.({ width, height }));
  };
  const options = state && !VIEWPORTS.some((item) => viewportLabel(item) === viewportLabel(state.viewport))
    ? [state.viewport, ...VIEWPORTS] : VIEWPORTS;
  return (
    <section className="wb-browser-preview" aria-label={text.title}>
      <form className="wb-preview-address" onSubmit={(event) => { event.preventDefault(); open(); }}>
        <Globe size={15} />
        <input ref={field} type="url" aria-label={text.address} title={text.authorize}
          placeholder={locale === "zh" ? "输入本地开发地址，例如 http://127.0.0.1:5173" : "Enter local dev URL, e.g. http://127.0.0.1:5173"}
          value={address} autoComplete="off" spellCheck={false} onChange={(event) => setAddress(event.currentTarget.value)} />
        <button type="submit" disabled={!address.trim() || pending || Boolean(state?.replay) ||
          Boolean(state?.recording && !currentOrigin)}>{currentOrigin ? text.navigate : text.open}</button>
        {state && !state.recording && !state.replay ? (
          <WorkbenchIconButton label={text.close} onClick={() => void run(() => window.beichen.closeWorkbenchPreview?.())}>
            <X size={15} />
          </WorkbenchIconButton>
        ) : null}
      </form>
      {window.beichen.devServerDiscovery && !state?.recording && !state?.replay ? (
        <WorkbenchDevServerPicker api={window.beichen.devServerDiscovery} scopeKey={JSON.stringify([cwd, sessionId ?? ""])} locale={locale}
          onSelect={(url) => {
            // The candidate only fills the field; Open preview remains the explicit origin approval.
            setAddress(url);
            window.requestAnimationFrame(() => field.current?.focus());
          }} />
      ) : null}
      {state && controls ? <div className="wb-review-actions wb-preview-actions">
        {window.beichen.setWorkbenchPreviewViewport ? <>
          <PaneSelect label={text.viewport} disabled={pending || Boolean(state.replay)} value={viewportLabel(state.viewport)}
            onChange={(next) => {
              const size = options.find((item) => viewportLabel(item) === next);
              if (size) void run(() => window.beichen.setWorkbenchPreviewViewport?.(size));
            }}>
            {options.map((item) => <option key={viewportLabel(item)}>{viewportLabel(item)}</option>)}
          </PaneSelect>
          <button type="button" title={text.fit} aria-label={text.fit} disabled={pending || Boolean(state.replay)} onClick={fit}><Monitor size={14} /></button>
        </> : null}
        {window.beichen.focusWorkbenchPreview ? <WorkbenchIconButton label={text.focus}
          onClick={() => void window.beichen.focusWorkbenchPreview?.().catch((failure: Error) => setError(failure.message))}>
          <MousePointer2 size={14} />
        </WorkbenchIconButton> : null}
        {window.beichen.startWorkbenchPreviewRecording && window.beichen.stopWorkbenchPreviewRecording ? (
          <button type="button" disabled={pending || Boolean(state.replay)}
            onClick={() => void run(() => state.recording ? window.beichen.stopWorkbenchPreviewRecording?.()
              : window.beichen.startWorkbenchPreviewRecording?.(), Boolean(state.recording))}>
            {state.recording ? <CircleStop size={14} /> : <Circle size={14} />}
            {state.recording ? text.stopRecord : text.record}
          </button>
        ) : null}
        {window.beichen.captureWorkbenchPreview ? (
          <button type="button" disabled={pending || Boolean(state.replay)} onClick={() =>
            void run(() => window.beichen.captureWorkbenchPreview?.({ assertOnReplay: Boolean(state.recording) }), true)}>
            <Camera size={14} />{state.recording ? text.captureCheck : text.capture}
          </button>
        ) : null}
      </div> : null}
      {error || state?.error ? <p className="wb-error" role="alert">{error || state?.error}</p> : null}
      {state?.recording ? <p className="wb-preview-status" role="status">
        {text.recording} · {state.recording.stepCount} {text.steps}{state.recording.truncated ? ` · ${text.recordingLimit}` : ""}
      </p> : null}
      {state?.replay ? <div className="wb-review-actions wb-preview-status">
        <span role="status">{state.replay.cancelling ? text.cancelling : `${text.replaying} ${state.replay.index}/${state.replay.total}`}</span>
        {window.beichen.cancelWorkbenchPreviewReplay ? <button type="button" disabled={state.replay.cancelling}
          onClick={() => void window.beichen.cancelWorkbenchPreviewReplay?.().catch((failure: Error) => setError(failure.message))}>{text.cancelReplay}</button> : null}
      </div> : null}
      <div className="wb-preview-native" ref={host}>
        {!state || state.loading ? <p className="wb-empty">{state ? text.loading : text.empty}</p> : null}
      </div>
      {state?.diagnostics.length ? (
        <details className="wb-disclosure wb-preview-diagnostics">
          <summary>{text.diagnostics} · {state.diagnostics.length}
            {state.diagnostics.some((row) => row.fails) ? <span className="wb-error"> · {state.diagnostics.filter((row) => row.fails).length} {text.pageErrors}</span> : null}</summary>
          <ul>{state.diagnostics.map((row) => (
            <li key={row.id} data-severity={row.severity} data-fails={row.fails || undefined}>
              <strong>{text[row.kind]}</strong><span>{row.message}</span>{row.url ? <code>{row.url}</code> : null}
            </li>
          ))}</ul>
        </details>
      ) : null}
      {artifacts.length ? (
        <details className="wb-disclosure wb-preview-artifacts">
          <summary>{text.artifacts} · {artifacts.length}</summary>
          <ul>{artifacts.map((artifact) => (
            <li key={artifact.id}>
              <strong>{text[artifact.kind]}{artifact.result ? ` · ${text[artifact.result]}` : ""}</strong>
              <time>{clock.format(artifact.createdAt)}</time>
              {artifact.failure ? <span>{artifact.failure}</span> : null}
              <div className="wb-review-actions">
                <WorkbenchIconButton label={text.showFile} onClick={() => void window.beichen.showItem(artifact.filePath)}><ExternalLink size={14} /></WorkbenchIconButton>
                {artifact.kind !== "screenshot" && window.beichen.readWorkbenchBrowserArtifact ? (
                  <button type="button" disabled={pending} onClick={() => {
                    if (inspected?.artifact.id === artifact.id) setInspected(null);
                    else void run(async () => setInspected(await window.beichen.readWorkbenchBrowserArtifact?.({ artifactId: artifact.id }) ?? null));
                  }}>{inspected?.artifact.id === artifact.id ? text.hideActions : text.inspect}</button>
                ) : null}
                {artifact.kind === "recording" && !artifact.truncated && artifact.stepCount && controls &&
                  artifact.origin === state?.origin && window.beichen.replayWorkbenchPreview ? (
                  <button type="button" disabled={pending || Boolean(state?.recording) || Boolean(state?.replay)}
                    onClick={() => void run(() => window.beichen.replayWorkbenchPreview?.({ artifactId: artifact.id }), true)}>
                    <Play size={14} />{text.replay}
                  </button>
                ) : null}
              </div>
              {inspected?.artifact.id === artifact.id ? <ol className="wb-preview-trail">
                {inspected.steps.map((step, index) => (
                  <li key={index}><span>{text.action[step.type]}</span><code>{describeBrowserStep(step)}</code></li>
                ))}
                {inspected.results.map((step) => (
                  <li key={step.index}><span>{text.action[step.type as keyof typeof text.action] || step.type} · {step.passed ? text.passed : text.failed}</span>
                    {step.failure ? <span>{step.failure}</span> : null}</li>
                ))}
              </ol> : null}
            </li>
          ))}</ul>
        </details>
      ) : null}
    </section>
  );
}
