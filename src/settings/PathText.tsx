import { useLayoutEffect, useRef } from "react";

/** A folder path truncated in the middle: the drive and the last folder stay visible, the full path is the tooltip. */
export function PathText({ path }: { path: string }) {
  const cut = Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/"));
  const head = cut > 0 ? path.slice(0, cut) : path;
  const tail = cut > 0 ? path.slice(cut) : "";
  const box = useRef<HTMLElement>(null);
  const headRef = useRef<HTMLSpanElement>(null);
  // A monospace ellipsis carries a blank cell after its dots; when the head is cut, the tail closes up to it so no gap shows before the separator.
  useLayoutEffect(() => {
    const node = box.current;
    const first = headRef.current;
    if (!node || !first) return undefined;
    const measure = () => { node.dataset.cut = first.scrollWidth > first.clientWidth + 1 ? "true" : "false"; };
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [path]);
  return (
    <code ref={box} className="wb-setting-path" title={path}>
      <span ref={headRef} className="wb-setting-path-head">{head}</span>
      {tail ? <span className="wb-setting-path-tail">{tail}</span> : null}
    </code>
  );
}
