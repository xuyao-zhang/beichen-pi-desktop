import { Component, type ErrorInfo, type ReactNode } from "react";
import { AlertTriangle, RotateCcw } from "lucide-react";
import type { Locale } from "./types";
import "./workbenchErrorBoundary.css";

const copy = {
  zh: {
    panel: (name: string) => `“${name}”出错了，已停止显示。`,
    surface: "此区域出错了，已停止显示。会话和 Agent 不受影响。",
    retry: "重新加载此区域", reload: "重新加载窗口", details: "错误详情",
  },
  en: {
    panel: (name: string) => `“${name}” stopped working and was closed.`,
    surface: "This area stopped working and was closed. The session and the agent are not affected.",
    retry: "Reload this area", reload: "Reload window", details: "Error details",
  },
} as const;

type Props = {
  children: ReactNode;
  locale: Locale;
  /** The panel's visible name; omitted for a main surface. */
  label?: string;
  /** Offer a window reload, for the outermost boundary. */
  window?: boolean;
  /** Any change remounts the children after a failure, e.g. a new session. */
  resetKey?: unknown;
};

type State = { error?: Error; resetKey?: unknown; attempt: number };

/**
 * Contains a rendering failure to one panel or surface. The rest of the
 * window, the transcript and the running Agent keep working, and the user can
 * remount the area. The error is reported to the console for diagnostics.
 */
export class WorkbenchErrorBoundary extends Component<Props, State> {
  state: State = { attempt: 0 };

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    if (props.resetKey !== state.resetKey) return { resetKey: props.resetKey, ...(state.error ? { error: undefined, attempt: state.attempt + 1 } : {}) };
    return null;
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error(`[beichen] ${this.props.label ?? "surface"} failed`, error, info.componentStack);
  }

  render() {
    const { error, attempt } = this.state;
    if (!error) return <WorkbenchBoundaryKey key={attempt}>{this.props.children}</WorkbenchBoundaryKey>;
    const text = copy[this.props.locale] ?? copy.en;
    const summary = (error.message || error.name || "Error").split("\n")[0].slice(0, 240);
    return <div className="wb-error-boundary" role="alert" data-boundary={this.props.label ?? "surface"}>
      <p><AlertTriangle size={15} aria-hidden="true" />{this.props.label ? text.panel(this.props.label) : text.surface}</p>
      <details><summary>{text.details}</summary><code>{summary}</code></details>
      <div className="wb-error-actions">
        <button type="button" onClick={() => this.setState((state) => ({ error: undefined, attempt: state.attempt + 1 }))}>
          <RotateCcw size={13} aria-hidden="true" />{text.retry}
        </button>
        {this.props.window ? <button type="button" onClick={() => window.location.reload()}>{text.reload}</button> : null}
      </div>
    </div>;
  }
}

// A keyed wrapper so "retry" remounts the children with fresh state.
function WorkbenchBoundaryKey({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
