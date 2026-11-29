import { useEffect, useState } from "react";

/**
 * The illustration behind an art theme's gallery tile. Each WebP is about 1 kB; they load on first use (the gallery
 * opens) and never with the shell, so the entry bundle carries none of them.
 */
const LOADERS: Readonly<Record<string, () => Promise<{ default: string }>>> = {
  cream: () => import("./art/cream.webp"),
  ink: () => import("./art/ink.webp"),
  midnight: () => import("./art/midnight.webp"),
  nekomimi: () => import("./art/nekomimi.webp"),
  wuxia: () => import("./art/wuxia.webp"),
};
const loaded = new Map<string, string>();

/** The image URL for a theme id once it has loaded, or undefined (while loading, or for a theme without art). */
export function useThemeArt(id: string | undefined): string | undefined {
  const [url, setUrl] = useState(() => (id ? loaded.get(id) : undefined));
  useEffect(() => {
    if (!id || !LOADERS[id]) { setUrl(undefined); return; }
    const cached = loaded.get(id);
    if (cached) { setUrl(cached); return; }
    let live = true;
    LOADERS[id]().then((module) => { loaded.set(id, module.default); if (live) setUrl(module.default); }, () => {});
    return () => { live = false; };
  }, [id]);
  return url;
}
