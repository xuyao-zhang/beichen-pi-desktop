import { Component, Fragment, type ErrorInfo, type ReactNode } from "react";
import { AlertTriangle, ClipboardCopy, RotateCcw } from "lucide-react";
import { diagnosticsText, documentLocale, errorCopy, isChunkLoadError } from "./errorDiagnostics";
import "./workbenchErrorBoundary.css";

interface BoundaryProps {
  /** Names the failing surface in diagnostics, for example "inspector:files". */
  scope: string;
  /** app: the whole window; pane: one panel; row: one transcript row. */
  variant: "app" | "pane" | "row";
  /** When any of these change after a failure, the boundary tries its children again. */
  resetKeys?: readonly unknown[];
  children: ReactNode;
}

interface BoundaryState {
  error?: unknown;
  componentStack?: string;
  copied?: "ok" | "failed";
  generation: number;
}

/** The window fallback follows the theme the app last stored, since the shell that applies it is gone. */
function storedTone() {
  try { return ["paper", "cream"].includes(window.localStorage.getItem("beichen-theme-v1.1") ?? "") ? "parchment" : "charcoal"; } catch { return "charcoal"; }
}

function copyWithSelection(text: string) {
  const field = document.createElement("textarea");
  field.value = text;
  field.setAttribute("readonly", "");
  field.style.position = "fixed";
  field.style.opacity = "0";
  field.style.pointerEvents = "none";
  const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  document.body.append(field);
  try {
    field.select();
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    field.remove();
    previous?.focus({ preventScroll: true });
  }
}

function changed(left: readonly unknown[] | undefined, right: readonly unknown[] | undefined) {
  if (left === right) return false;
  if (!left || !right || left.length !== right.length) return true;
  return left.some((value, index) => !Object.is(value, right[index]));
}

/**
 * Contains a render failure to the surface that failed, so one malformed tool
 * result or one panel cannot take down the composer and its draft.
 */
export class WorkbenchErrorBoundary extends Component<BoundaryProps, BoundaryState> {
  state: BoundaryState = { generation: 0 };

  static getDerivedStateFromError(error: unknown): Partial<BoundaryState> {
    return { error, copied: undefined };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    this.setState({ componentStack: info.componentStack ?? undefined });
    console.error(`[beichen] ${this.props.scope} failed to render`, error, info.componentStack);
  }

  componentDidUpdate(previous: BoundaryProps) {
    if (this.state.error !== undefined && changed(previous.resetKeys, this.props.resetKeys)) this.retry();
  }

  retry = () => {
    this.setState((state) => ({ error: undefined, componentStack: undefined, copied: undefined, generation: state.generation + 1 }));
  };

  copyDiagnostics = async () => {
    const text = diagnosticsText({ scope: this.props.scope, error: this.state.error, componentStack: this.state.componentStack,
      userAgent: navigator.userAgent });
    try {
      await navigator.clipboard.writeText(text);
      this.setState({ copied: "ok" });
    } catch {
      // The async clipboard needs a focused document; the editing command does not.
      this.setState({ copied: copyWithSelection(text) ? "ok" : "failed" });
    }
  };

  render() {
    const { error, copied, generation } = this.state;
    if (error === undefined) return <Fragment key={generation}>{this.props.children}</Fragment>;
    const { variant, scope } = this.props;
    const text = errorCopy(documentLocale());
    const chunk = isChunkLoadError(error);
    const reloadWindow = variant === "app" || chunk;
    const status = copied === "ok" ? text.copied : copied === "failed" ? text.copyFailed : "";
    const actions = <div className="wb-error-boundary-actions">
      {variant === "row" && !chunk ? null : <button type="button" className="wb-error-boundary-primary"
        onClick={reloadWindow ? () => window.location.reload() : this.retry}>
        <RotateCcw size={13} aria-hidden="true" />{reloadWindow ? text.reloadWindow : text.reloadPane}
      </button>}
      <button type="button" onClick={() => void this.copyDiagnostics()}>
        <ClipboardCopy size={13} aria-hidden="true" />{text.copy}
      </button>
      <span className="wb-error-boundary-status" role="status" aria-live="polite">{status}</span>
    </div>;
    if (variant === "row") {
      return <div className="wb-error-boundary wb-error-boundary-row" role="alert" data-error-scope={scope}>
        <AlertTriangle size={14} aria-hidden="true" /><span>{chunk ? text.chunkBody : text.rowBody}</span>{actions}
      </div>;
    }
    return <div className={`wb-error-boundary wb-error-boundary-${variant}`} role="alert" data-error-scope={scope}
      data-tone={variant === "app" ? storedTone() : undefined}>
      <AlertTriangle size={variant === "app" ? 22 : 18} aria-hidden="true" />
      <h2>{variant === "app" ? text.appTitle : text.paneTitle}</h2>
      <p>{chunk ? text.chunkBody : variant === "app" ? text.appBody : text.paneBody}</p>
      {error instanceof Error && error.message ? <code>{error.message.slice(0, 300)}</code> : null}
      {actions}
    </div>;
  }
}
