/**
 * Apply a theme change so the next painted frame already shows the complete new palette.
 * Colour transitions are suspended for the switch (see workbenchTheme.css) and restored
 * after two animation frames, once the new styles have been committed and painted.
 */
export function switchThemeAtomically(apply: () => void, root: HTMLElement = document.documentElement) {
  const attribute = "data-wb-theme-switching";
  const token = String(Number(root.getAttribute(attribute) || 0) + 1);
  root.setAttribute(attribute, token);
  try {
    apply();
  } finally {
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (root.getAttribute(attribute) === token) root.removeAttribute(attribute);
    }));
  }
}
