/** The 北辰 Pi mark: a ring with a four-point star (Polaris), monochrome in currentColor. */
export function BrandMark({ size = 18, className }: { size?: number; className?: string }) {
  return <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">
    <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="1.6" />
    <path d="M12 5.2 13.4 10.6 18.8 12 13.4 13.4 12 18.8 10.6 13.4 5.2 12 10.6 10.6Z" fill="currentColor" />
  </svg>;
}
