import type { CSSProperties } from "react";
import type { ThemePreview } from "../themes.ts";

/** A miniature shell in a theme's colours: sidebar strip, a user bubble, two prose lines and the composer. An art theme's illustration shows behind it. */
export function ThemeMiniature({ preview, art }: { preview: ThemePreview; art?: string }) {
  return (
    <span className="wb-theme-preview" aria-hidden="true" data-art={art ? "" : undefined}
      style={{ background: preview.canvas, ...(art ? { "--wb-tile-art": `url("${art}")` } : {}) } as CSSProperties}>
      <span className="wb-theme-preview-sidebar" style={{ background: preview.sidebar }}>
        <i style={{ background: preview.raised, boxShadow: `inset 2px 0 ${preview.accent}` }} /><i style={{ background: preview.meta }} /><i style={{ background: preview.meta }} />
      </span>
      <span className="wb-theme-preview-main">
        <span className="wb-theme-preview-bubble" style={{ background: preview.raised }}><i style={{ background: preview.meta }} /></span>
        <i className="wb-theme-preview-line" style={{ background: preview.text }} />
        <i className="wb-theme-preview-line is-short" style={{ background: preview.meta }} />
        <span className="wb-theme-preview-composer" style={{ background: preview.raised }}><b style={{ background: preview.accent }} /></span>
      </span>
    </span>
  );
}
