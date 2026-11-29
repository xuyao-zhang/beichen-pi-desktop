import { useEffect, useRef, type ComponentProps } from "react";
import { X } from "lucide-react";
import CustomizePage from "./CustomizePage.tsx";
import "./customize.css";

/**
 * Customize as a main-area layer over the conversation, until the shell gives it a sidebar route
 * (E1's Customize entry renders CustomizePage directly). Esc or the close button returns to the session.
 */
export default function CustomizeOverlay(props: ComponentProps<typeof CustomizePage> & { onClose: () => void }) {
  const { onClose, ...page } = props;
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>("[role=tab][aria-selected=true]")?.focus();
    return () => previous?.focus?.();
  }, []);
  return (
    <section ref={ref} className="cz-overlay" aria-label={props.locale === "zh" ? "自定义" : "Customize"}
      onKeyDown={(event) => { if (event.key === "Escape" && !event.defaultPrevented) { event.stopPropagation(); onClose(); } }}>
      <button type="button" className="cz-close" aria-label={props.locale === "zh" ? "关闭自定义" : "Close Customize"} onClick={onClose}>
        <X size={16} strokeWidth={1.75} />
      </button>
      <CustomizePage {...page} />
    </section>
  );
}
