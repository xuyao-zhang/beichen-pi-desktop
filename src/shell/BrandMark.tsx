/** The 北辰 Pi mark: a ring with a four-point star (Polaris), monochrome in currentColor. */
export function BrandMark({ size = 18, className }: { size?: number; className?: string }) {
  return <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">
    <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="1.6" />
    <path d="M12 5.2 13.4 10.6 18.8 12 13.4 13.4 12 18.8 10.6 13.4 5.2 12 10.6 10.6Z" fill="currentColor" />
  </svg>;
}

/** The small four-point star next to the name (the meteor easter egg's handle). */
export function StarGlyph({ size = 12 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 12 12" aria-hidden="true" focusable="false">
    <path d="M6 0.8 7.1 4.9 11.2 6 7.1 7.1 6 11.2 4.9 7.1 0.8 6 4.9 4.9Z" fill="currentColor" />
  </svg>;
}
