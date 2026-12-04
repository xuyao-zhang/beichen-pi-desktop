import { useLayoutEffect } from "react";

/**
 * Publishes the distance from the top of the composer zone to the bottom of the window as `--wb-composer-clearance`,
 * so a floating toast sits above the composer and above a pending approval card, never over their buttons.
 * Without a composer (Settings and the other pages) the last value stays, so a toast keeps its place. The zone's own size changes (a card arriving, a longer prompt) and the window's are observed.
 */
export function useComposerClearance(active: boolean) {
  useLayoutEffect(() => {
    const style = document.documentElement.style;
    const zone = active && document.querySelector(".composer-zone");
    if (!zone) return;
    const observer = new ResizeObserver(() => style.setProperty("--wb-composer-clearance", `${innerHeight - zone.getBoundingClientRect().top}px`));
    observer.observe(zone);
    observer.observe(document.body);
    return () => observer.disconnect();
  }, [active]);
}
