import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import "./workbenchTranscript.css";
import "../welcome/surfaceCraft.css";

function extractLatestLine(children: ReactNode): string {
  const raw = typeof children === "string"
    ? children
    : Array.isArray(children)
      ? children.filter((item): item is string => typeof item === "string").join("\n")
      : "";
  if (!raw) return "";
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.replace(/^[-*#>\s]+/, "").trim())
    .filter(Boolean);
  return (lines[lines.length - 1] ?? "").slice(0, 140);
}

export function TranscriptReasoningViewport({ children, label, className, live = true }:
  { children: ReactNode; label: string; className?: string; live?: boolean }) {
  const viewport = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const following = useRef(live);
  const interactiveUntil = useRef(0);
  const [expanded, setExpanded] = useState(!live);
  const userToggledRef = useRef(false);

  // When a live stream settles and the user didn't explicitly collapse it, keep full view available.
  useEffect(() => {
    if (!live && !userToggledRef.current) {
      setExpanded(true);
    }
  }, [live]);

  const latestPreview = useMemo(() => extractLatestLine(children), [children]);

  useLayoutEffect(() => {
    if (!expanded) return;
    const port = viewport.current;
    const body = content.current;
    if (!port || !body) return;
    const follow = () => {
      if (following.current) port.scrollTo({ top: port.scrollHeight, behavior: "instant" });
    };
    follow();
    const resize = new ResizeObserver(follow);
    resize.observe(body);
    return () => resize.disconnect();
  }, [expanded]);

  const toggleExpanded = () => {
    userToggledRef.current = true;
    setExpanded((current) => !current);
  };

  const isZh = /[\u4e00-\u9fff]/.test(label);
  const tickerFallback = isZh ? "正在思考…" : "Thinking…";
  const expandLabel = expanded
    ? (isZh ? "收起" : "Collapse")
    : (isZh ? "展开" : "Expand");

  return (
    <div className="wb-reasoning-ticker-wrap">
      {live ? (
        <button
          type="button"
          className="wb-reasoning-ticker"
          aria-expanded={expanded}
          data-testid="reasoning-live-ticker"
          onClick={toggleExpanded}
        >
          <span className="wb-reasoning-ticker-dot" aria-hidden="true" />
          <span className="wb-reasoning-ticker-text" title={latestPreview || tickerFallback}>
            {latestPreview || tickerFallback}
          </span>
          <span className="wb-reasoning-ticker-action">{expandLabel}</span>
          <ChevronRight
            size={12}
            aria-hidden="true"
            style={{ transform: expanded ? "rotate(90deg)" : undefined }}
          />
        </button>
      ) : null}
      {expanded ? (
        <div
          aria-label={label}
          role="region"
          className={["wb-live-reasoning-scroll", className].filter(Boolean).join(" ")}
          tabIndex={0}
          ref={viewport}
          onWheelCapture={(event) => { if (event.deltaY) interactiveUntil.current = performance.now() + 275; }}
          onKeyDownCapture={() => { interactiveUntil.current = performance.now() + 275; }}
          onPointerDownCapture={() => { interactiveUntil.current = performance.now() + 1_000; }}
          onScroll={(event) => {
            const port = event.currentTarget;
            if (performance.now() < interactiveUntil.current) following.current = port.scrollHeight - port.clientHeight - port.scrollTop <= 1;
          }}
        >
          <div ref={content}>{children}</div>
        </div>
      ) : null}
    </div>
  );
}
