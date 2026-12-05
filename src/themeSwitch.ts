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

/**
 * Sync <html> and <body> theme attributes, color-scheme, and canvas/text colors
 * whenever switching between dark (Obsidian) and light (Paper) themes.
 */
export function syncDocumentTheme(
  appearance: { style?: object; "data-theme-dark"?: "true" | "false" } & object,
  root: HTMLElement = document.documentElement,
) {
  const attrs = appearance as Record<string, unknown>;
  const dark = attrs["data-theme-dark"] === "true";
  for (const [name, value] of Object.entries(attrs)) {
    if (name.startsWith("data-") && value != null) root.setAttribute(name, String(value));
  }
  const styleMap = (attrs.style ?? {}) as Record<string, string | number | undefined>;
  for (const [name, value] of Object.entries(styleMap)) {
    if (value != null) root.style.setProperty(name, String(value));
  }
  const canvas = (typeof styleMap["--wb-canvas"] === "string" && styleMap["--wb-canvas"])
    || (dark ? "#1c1c1b" : "#faf9f7");
  const text = (typeof styleMap["--wb-text"] === "string" && styleMap["--wb-text"])
    || (dark ? "#ecebe7" : "#1c1c1b");
  const scheme = dark ? "dark" : "light";
  root.style.colorScheme = scheme;
  root.style.backgroundColor = canvas;
  root.style.color = text;
  const body = root.ownerDocument?.body;
  if (body) {
    body.style.colorScheme = scheme;
    body.style.backgroundColor = canvas;
    body.style.color = text;
  }
}
