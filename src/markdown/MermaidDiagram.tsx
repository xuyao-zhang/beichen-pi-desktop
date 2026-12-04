import { createElement, memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Check, Code2, Copy, Eye, Minus, Plus, RotateCcw } from "lucide-react";
import { usePreference } from "../settings/usePreferences.ts";
import { parseMermaidDiagram, serializeMermaidSvg, type SvgNode } from "./mermaidSvg";
import "./markdownRich.css";

const COPY = {
  zh: {
    source: "源码",
    diagram: "图表",
    copySvg: "复制 SVG",
    copied: "已复制",
    zoomIn: "放大图表",
    zoomOut: "缩小图表",
    resetZoom: "重置缩放",
    diagramLabel: "Mermaid 图表",
    unsupported: "无法渲染此图表，已显示源码",
  },
  en: {
    source: "Source",
    diagram: "Diagram",
    copySvg: "Copy SVG",
    copied: "Copied",
    zoomIn: "Zoom in",
    zoomOut: "Zoom out",
    resetZoom: "Reset zoom",
    diagramLabel: "Mermaid diagram",
    unsupported: "Unable to render diagram; showing source",
  },
};

function renderSvgNode(node: SvgNode | string, key: number): ReactNode {
  if (typeof node === "string") return node;
  const props: Record<string, unknown> = { key };
  if (node.attrs) {
    for (const [k, v] of Object.entries(node.attrs)) {
      if (k === "class") props.className = v;
      else props[k] = v;
    }
  }
  const children = node.children?.map((child, idx) => renderSvgNode(child, idx));
  return createElement(node.tag, props, children);
}

const MermaidDiagram = memo(function MermaidDiagram({ code }: { code: string }) {
  const [locale] = usePreference("general.locale");
  const copy = COPY[locale];
  const [showSource, setShowSource] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [copied, setCopied] = useState(false);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const parsed = useMemo(() => parseMermaidDiagram(code), [code]);
  const hasError = Boolean(parsed.error);

  const handleCopySvg = () => {
    const svg = serializeMermaidSvg(parsed);
    void navigator.clipboard.writeText(svg).then(() => {
      setCopied(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 1500);
    }, () => undefined);
  };

  return (
    <div className="wb-mermaid-block" data-mermaid-kind={parsed.kind}>
      <div className="wb-mermaid-header">
        <span className="wb-mermaid-lang">mermaid · {parsed.kind}</span>
        <div className="wb-mermaid-actions">
          {!showSource && !hasError ? (
            <>
              <button
                type="button"
                className="wb-mermaid-btn"
                onClick={() => setZoom((z) => Math.max(0.5, Math.round((z - 0.15) * 100) / 100))}
                aria-label={copy.zoomOut}
                title={copy.zoomOut}
              >
                <Minus size={14} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="wb-mermaid-btn"
                onClick={() => setZoom(1)}
                aria-label={copy.resetZoom}
                title={copy.resetZoom}
              >
                {zoom === 1 ? "100%" : <RotateCcw size={13} aria-hidden="true" />}
              </button>
              <button
                type="button"
                className="wb-mermaid-btn"
                onClick={() => setZoom((z) => Math.min(2, Math.round((z + 0.15) * 100) / 100))}
                aria-label={copy.zoomIn}
                title={copy.zoomIn}
              >
                <Plus size={14} aria-hidden="true" />
              </button>
            </>
          ) : null}
          {!hasError ? (
            <button
              type="button"
              className="wb-mermaid-btn"
              onClick={() => setShowSource((v) => !v)}
              aria-pressed={showSource}
            >
              {showSource ? <Eye size={14} aria-hidden="true" /> : <Code2 size={14} aria-hidden="true" />}
              <span>{showSource ? copy.diagram : copy.source}</span>
            </button>
          ) : null}
          {!hasError ? (
            <button type="button" className="wb-mermaid-btn" onClick={handleCopySvg}>
              {copied ? <Check size={14} aria-hidden="true" className="wb-code-copied" /> : <Copy size={14} aria-hidden="true" />}
              <span aria-live="polite">{copied ? copy.copied : copy.copySvg}</span>
            </button>
          ) : null}
        </div>
      </div>

      {showSource || hasError ? (
        <div className="wb-mermaid-source">
          {hasError ? <p className="wb-mermaid-note">{copy.unsupported}</p> : null}
          <pre><code>{code}</code></pre>
        </div>
      ) : (
        <div className="wb-mermaid-canvas" role="img" aria-label={copy.diagramLabel}>
          <svg
            xmlns="http://www.w3.org/2000/svg"
            viewBox={parsed.viewBox}
            width={Math.round(parsed.width * zoom)}
            height={Math.round(parsed.height * zoom)}
            className="wb-mermaid-svg"
          >
            {parsed.defs?.length ? <defs>{parsed.defs.map((d, i) => renderSvgNode(d, i))}</defs> : null}
            {parsed.nodes.map((n, i) => renderSvgNode(n, i))}
          </svg>
        </div>
      )}
    </div>
  );
});

export default MermaidDiagram;
