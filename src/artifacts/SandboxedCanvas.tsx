import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  Code2,
  Copy,
  Maximize2,
  Minimize2,
  Minus,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
} from "lucide-react";
import type { ArtifactRecord } from "../../electron/artifacts/contracts";
import type { ArtifactText } from "../artifactCopy";
import {
  buildSandboxedSrcdoc,
  CANVAS_BRIDGE_CHANNEL,
  CANVAS_CSP,
  createCanvasNonce,
  readActiveThemeTokens,
  SANDBOX_ATTR,
  validateIncomingCanvasMessage,
} from "./canvasSecurity";

function encodeBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 1.75;
const MAX_ACTIONS_PER_SEC = 20;

type CanvasRecord = Extract<ArtifactRecord, { kind: "canvas" }>;

export function SandboxedCanvas({
  artifact,
  text,
  current,
}: {
  artifact: CanvasRecord;
  text: ArtifactText;
  current: boolean;
}) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [reloadCount, setReloadCount] = useState(0);
  const [showSource, setShowSource] = useState(false);
  const [copied, setCopied] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [height, setHeight] = useState(artifact.content.height ?? 360);
  const [mcpHtml, setMcpHtml] = useState<string | null>(null);
  const [mcpLoading, setMcpLoading] = useState(false);
  const [mcpError, setMcpError] = useState("");
  const [lastAction, setLastAction] = useState<{ actionId: string; ok: boolean; error?: string } | null>(null);
  const [themeTokens, setThemeTokens] = useState<Record<string, string>>(() => readActiveThemeTokens());
  const actionTimestamps = useRef<number[]>([]);

  const canvasId = `${artifact.id}:r${artifact.revision}:m${reloadCount}`;
  const nonce = useMemo(() => createCanvasNonce(), [canvasId]);

  const mcpUi = artifact.content.mcpUi;
  const loadMcpUi = useCallback(() => {
    if (!mcpUi) return;
    const reader = window.beichen?.readMcpUiResource;
    if (!reader) {
      setMcpError(text.canvasMcpUnavailable);
      return;
    }
    setMcpLoading(true);
    setMcpError("");
    void reader(mcpUi).then(
      (resource) => {
        setMcpHtml(resource.text);
        setMcpLoading(false);
      },
      (failure: unknown) => {
        setMcpError(failure instanceof Error ? failure.message : String(failure));
        setMcpLoading(false);
      },
    );
  }, [mcpUi, text.canvasMcpUnavailable]);

  useEffect(() => {
    if (mcpUi) loadMcpUi();
  }, [mcpUi, reloadCount, loadMcpUi]);

  const rawHtml = mcpUi ? (mcpHtml ?? "") : (artifact.content.html ?? "");

  const useCanvasProtocol = typeof window !== "undefined" && typeof window.beichen?.readWorkbenchArtifact === "function";

  const frameUrl = useMemo(() => {
    if (!useCanvasProtocol || !rawHtml) return "";
    const themeParam = encodeBase64Url(JSON.stringify(themeTokens));
    if (mcpUi) {
      return `beichen-canvas://render/mcp/${encodeURIComponent(mcpUi.serverId)}?uri=${encodeURIComponent(mcpUi.uri)}&cid=${encodeURIComponent(canvasId)}&nonce=${nonce}&theme=${themeParam}`;
    }
    return `beichen-canvas://render/artifact/${encodeURIComponent(artifact.id)}/${artifact.revision}?cid=${encodeURIComponent(canvasId)}&nonce=${nonce}&theme=${themeParam}`;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [useCanvasProtocol, rawHtml, mcpUi?.serverId, mcpUi?.uri, artifact.id, artifact.revision, canvasId, nonce]);

  const srcdoc = useMemo(() => {
    if (useCanvasProtocol || !rawHtml) return "";
    return buildSandboxedSrcdoc({ html: rawHtml, canvasId, nonce, themeTokens });
    // Intentionally exclude themeTokens from triggering full iframe reload; live updates go over postMessage.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [useCanvasProtocol, rawHtml, canvasId, nonce]);

  // Live theme sync (Obsidian / Paper / Art) without resetting iframe state.
  useEffect(() => {
    if (typeof window === "undefined" || typeof MutationObserver === "undefined") return;
    const shell = document.querySelector(".workbench-shell") ?? document.documentElement;
    const sync = () => {
      const next = readActiveThemeTokens(shell);
      setThemeTokens(next);
      try {
        iframeRef.current?.contentWindow?.postMessage(
          { channel: CANVAS_BRIDGE_CHANNEL, canvasId, nonce, type: "theme-update", tokens: next },
          "*",
        );
      } catch {
        // Ignore if iframe is not mounted.
      }
    };
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["style", "class", "data-theme", "data-workbench-tone"] });
    if (shell !== document.documentElement) {
      observer.observe(shell, { attributes: true, attributeFilter: ["style", "class", "data-theme", "data-workbench-tone"] });
    }
    return () => observer.disconnect();
  }, [canvasId, nonce]);

  // Strict typed bidirectional postMessage bridge.
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const targetWindow = iframeRef.current?.contentWindow;
      const validated = validateIncomingCanvasMessage(event, {
        source: targetWindow,
        canvasId,
        nonce,
        allowedActions: artifact.content.allowedActions,
      });
      if (!validated) return;
      if (validated.kind === "ready") {
        const tokens = readActiveThemeTokens();
        try {
          targetWindow?.postMessage(
            { channel: CANVAS_BRIDGE_CHANNEL, canvasId, nonce, type: "theme-update", tokens },
            "*",
          );
        } catch {
          // Ignore postMessage failure.
        }
        return;
      }
      if (validated.kind === "resize") {
        setHeight(validated.height);
        return;
      }
      if (validated.kind === "action") {
        const now = Date.now();
        actionTimestamps.current = actionTimestamps.current.filter((ts) => now - ts < 1000);
        if (actionTimestamps.current.length >= MAX_ACTIONS_PER_SEC) {
          setLastAction({ actionId: validated.actionId, ok: false, error: text.canvasRateLimited });
          return;
        }
        actionTimestamps.current.push(now);
        const sender = current ? window.beichen?.sendArtifactCanvasAction : undefined;
        if (!sender) {
          setLastAction({ actionId: validated.actionId, ok: false, error: text.canvasActionReadOnly });
          return;
        }
        void sender({
          artifactId: artifact.id,
          revision: artifact.revision,
          actionId: validated.actionId,
          payload: validated.payload,
        }).then(
          (result) => {
            setLastAction({ actionId: validated.actionId, ok: result.ok, error: result.error });
            try {
              targetWindow?.postMessage(
                {
                  channel: CANVAS_BRIDGE_CHANNEL,
                  canvasId,
                  nonce,
                  type: "action-result",
                  actionId: validated.actionId,
                  ok: result.ok,
                  delivered: result.delivered,
                  error: result.error,
                },
                "*",
              );
            } catch {
              // Ignore postMessage failure.
            }
          },
          (failure: unknown) => {
            const msg = failure instanceof Error ? failure.message : String(failure);
            setLastAction({ actionId: validated.actionId, ok: false, error: msg });
          },
        );
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [artifact.id, artifact.revision, artifact.content.allowedActions, canvasId, nonce, current, text.canvasActionReadOnly, text.canvasRateLimited]);

  const copyHtml = () => {
    if (!rawHtml) return;
    void navigator.clipboard?.writeText(rawHtml).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    }).catch(() => undefined);
  };

  const clampCanvasZoom = (value: number) => Math.round(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value)) * 100) / 100;
  const effectiveHeight = expanded ? Math.max(height, 560) : height;

  return (
    <section
      className="wb-canvas-studio"
      data-canvas-expanded={expanded}
      data-canvas-id={canvasId}
      aria-label={text.canvas}
    >
      <div className="wb-canvas-toolbar">
        <span className="wb-badge wb-canvas-csp-badge" data-sandbox={SANDBOX_ATTR} title={text.canvasCspDetail}>
          <ShieldCheck size={13} aria-hidden="true" />
          <span>{text.canvasSandboxBadge}</span>
        </span>
        {mcpUi ? (
          <code className="wb-canvas-mcp-uri" title={mcpUi.uri}>{mcpUi.uri}</code>
        ) : null}
        <div className="wb-canvas-toolbar-actions">
          <button
            type="button"
            className="wb-icon-btn"
            aria-label={text.zoomOut}
            title={text.zoomOut}
            onClick={() => setZoom((z) => clampCanvasZoom(z - 0.15))}
          >
            <Minus size={13} aria-hidden="true" />
          </button>
          <span className="wb-zoom-readout">{Math.round(zoom * 100)}%</span>
          <button
            type="button"
            className="wb-icon-btn"
            aria-label={text.zoomIn}
            title={text.zoomIn}
            onClick={() => setZoom((z) => clampCanvasZoom(z + 0.15))}
          >
            <Plus size={13} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="wb-icon-btn"
            aria-label={text.zoomReset}
            title={text.zoomReset}
            onClick={() => setZoom(1)}
          >
            <RotateCcw size={13} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="wb-icon-btn"
            aria-label={text.canvasReload}
            title={text.canvasReload}
            onClick={() => { setLastAction(null); setReloadCount((c) => c + 1); }}
          >
            <RefreshCw size={13} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="wb-icon-btn"
            aria-label={text.canvasViewSource}
            title={text.canvasViewSource}
            aria-pressed={showSource}
            onClick={() => setShowSource((prev) => !prev)}
          >
            <Code2 size={13} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="wb-icon-btn"
            aria-label={text.canvasCopyHtml}
            title={text.canvasCopyHtml}
            disabled={!rawHtml}
            onClick={copyHtml}
          >
            {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
          </button>
          <button
            type="button"
            className="wb-icon-btn"
            aria-label={expanded ? text.canvasCollapse : text.canvasExpand}
            title={expanded ? text.canvasCollapse : text.canvasExpand}
            aria-pressed={expanded}
            onClick={() => setExpanded((prev) => !prev)}
          >
            {expanded ? <Minimize2 size={13} aria-hidden="true" /> : <Maximize2 size={13} aria-hidden="true" />}
          </button>
        </div>
      </div>

      {mcpLoading ? <p className="wb-artifact-muted" role="status">{text.canvasLoadingMcp}</p> : null}
      {mcpError ? <p className="wb-error" role="alert">{mcpError}</p> : null}

      {frameUrl || srcdoc ? (
        <div className="wb-canvas-viewport" style={{ height: effectiveHeight }}>
          <iframe
            key={canvasId}
            ref={iframeRef}
            className="wb-canvas-frame"
            title={artifact.title}
            sandbox={SANDBOX_ATTR}
            data-csp={CANVAS_CSP}
            referrerPolicy="no-referrer"
            allow=""
            {...(frameUrl ? { src: frameUrl } : { srcDoc: srcdoc })}
            style={{
              width: `${100 / zoom}%`,
              height: `${100 / zoom}%`,
              transform: zoom === 1 ? undefined : `scale(${zoom})`,
              transformOrigin: "top left",
            }}
          />
        </div>
      ) : null}

      {lastAction ? (
        <div className="wb-canvas-status" role="status" data-action-ok={lastAction.ok}>
          <span>{text.canvasLastAction}: <code>{lastAction.actionId}</code></span>
          <span>{lastAction.ok ? text.canvasActionDelivered : (lastAction.error || text.canvasActionRejected)}</span>
        </div>
      ) : null}

      {showSource && rawHtml ? (
        <pre className="wb-canvas-source" aria-label={text.canvasViewSource}><code>{rawHtml}</code></pre>
      ) : null}
    </section>
  );
}
