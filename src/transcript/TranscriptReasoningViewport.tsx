import { useLayoutEffect, useRef, type ReactNode } from "react";
import "./workbenchTranscript.css";

export function TranscriptReasoningViewport({ children, label, className, live = true }:
  { children: ReactNode; label: string; className?: string; live?: boolean }) {
  const viewport = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const following = useRef(live);
  const interactiveUntil = useRef(0);

  useLayoutEffect(() => {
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
  }, []);

  return <div aria-label={label} role="region" className={["wb-live-reasoning-scroll", className].filter(Boolean).join(" ")} tabIndex={0} ref={viewport}
    onWheelCapture={(event) => { if (event.deltaY) interactiveUntil.current = performance.now() + 275; }}
    onKeyDownCapture={() => { interactiveUntil.current = performance.now() + 275; }}
    onPointerDownCapture={() => { interactiveUntil.current = performance.now() + 1_000; }}
    onScroll={(event) => {
      const port = event.currentTarget;
      if (performance.now() < interactiveUntil.current) following.current = port.scrollHeight - port.clientHeight - port.scrollTop <= 1;
    }}>
    <div ref={content}>{children}</div>
  </div>;
}
