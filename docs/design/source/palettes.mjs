// Polaris palettes: single source for DESIGN_DIRECTION.md tables and the mockups' token blocks.
export const palettes = {
  codex: { // Obsidian (dark)
    '--wb-sidebar': '#161615', '--wb-canvas': '#1c1c1b', '--wb-panel': '#1f1f1e', '--wb-raised': '#262625',
    '--wb-hover': '#2c2c2a', '--wb-selected': '#333230', '--wb-border': '#2e2d2b', '--wb-strong-border': '#77736c',
    '--wb-text': '#ecebe7', '--wb-muted': '#bfbcb5', '--wb-meta': '#a19d96',
    '--wb-accent': '#d97757', '--wb-accent-hover': '#e0866a', '--wb-accent-text': '#1c1c1b', '--wb-accent-fg': '#e8957a',
    '--wb-accent-soft': '#d977571f',
    '--wb-good': '#8fbf86', '--wb-wait': '#dcae63', '--wb-fail': '#f08c7d', '--wb-info': '#8db3e2',
    '--wb-code-bg': '#171716', '--wb-code-header': '#1f1f1e', '--wb-code-text': '#e3e1db', '--wb-inline-code-bg': '#2c2c2a', '--wb-inline-code-text': '#efd2c4',
    '--wb-link': '#e8957a', '--wb-selection': '#d9775740', '--wb-scroll-thumb': '#ffffff26', '--wb-scroll-thumb-hover': '#ffffff40',
    '--wb-overlay': '#0a0a0a99', '--wb-focus': '#e0866a',
    '--wb-diff-add-bg': '#8fbf861a', '--wb-diff-del-bg': '#f08c7d1a', '--wb-diff-add-fg': '#8fbf86', '--wb-diff-del-fg': '#f08c7d',
    '--wb-syn-keyword': '#e39a7f', '--wb-syn-string': '#a8c48f', '--wb-syn-number': '#dcb36f', '--wb-syn-comment': '#8f8b84',
    '--wb-syn-function': '#93b6e0', '--wb-syn-type': '#86c0b4', '--wb-syn-constant': '#d3a0c4', '--wb-syn-punct': '#bfbcb5',
  },
  paper: { // Paper (light)
    '--wb-sidebar': '#f3f2ee', '--wb-canvas': '#faf9f7', '--wb-panel': '#f6f5f2', '--wb-raised': '#ffffff',
    '--wb-hover': '#edebe6', '--wb-selected': '#e3dfd6', '--wb-border': '#e5e2db', '--wb-strong-border': '#8c8880',
    '--wb-text': '#1f1e1c', '--wb-muted': '#4b4843', '--wb-meta': '#5f5c56',
    '--wb-accent': '#b4532f', '--wb-accent-hover': '#a04727', '--wb-accent-text': '#ffffff', '--wb-accent-fg': '#9c4626',
    '--wb-accent-soft': '#b4532f17',
    '--wb-good': '#3b6936', '--wb-wait': '#83591a', '--wb-fail': '#b03a2e', '--wb-info': '#2f5f99',
    '--wb-code-bg': '#f4f2ee', '--wb-code-header': '#eeebe5', '--wb-code-text': '#2a2825', '--wb-inline-code-bg': '#efece6', '--wb-inline-code-text': '#8a3c22',
    '--wb-link': '#9c4626', '--wb-selection': '#b4532f33', '--wb-scroll-thumb': '#00000024', '--wb-scroll-thumb-hover': '#0000003d',
    '--wb-overlay': '#1f1e1c47', '--wb-focus': '#b4532f',
    '--wb-diff-add-bg': '#3b693614', '--wb-diff-del-bg': '#b03a2e12', '--wb-diff-add-fg': '#3b6936', '--wb-diff-del-fg': '#b03a2e',
    '--wb-syn-keyword': '#a3462a', '--wb-syn-string': '#4b6b33', '--wb-syn-number': '#86581a', '--wb-syn-comment': '#6d6a63',
    '--wb-syn-function': '#305f97', '--wb-syn-type': '#2a6a64', '--wb-syn-constant': '#8a3f73', '--wb-syn-punct': '#55524c',
  },
};
export const shadows = {
  codex: { '--wb-shadow-1': '0 1px 2px #0000004d', '--wb-shadow-2': '0 4px 12px #00000059, inset 0 1px 0 #ffffff0a', '--wb-shadow-3': '0 16px 40px #00000080, inset 0 1px 0 #ffffff0a' },
  paper: { '--wb-shadow-1': '0 1px 2px #1f1e1c0f', '--wb-shadow-2': '0 4px 12px #1f1e1c14, 0 0 0 1px #1f1e1c08', '--wb-shadow-3': '0 16px 40px #1f1e1c24' },
};

// Art themes re-based on the same roles (only the roles that differ from the base listed; status/syntax derive from base).
export const artThemes = {
  ink:      { base: 'paper', '--wb-sidebar': '#ece7dd', '--wb-canvas': '#f4f0e8', '--wb-panel': '#efeae1', '--wb-raised': '#fbf9f4', '--wb-hover': '#e6e0d5', '--wb-selected': '#ddd6c9', '--wb-border': '#ddd6ca', '--wb-strong-border': '#857e72', '--wb-text': '#26221d', '--wb-muted': '#524c43', '--wb-meta': '#5f584e', '--wb-accent': '#a8382a', '--wb-accent-text': '#ffffff', '--wb-accent-fg': '#9a3326' },
  wuxia:    { base: 'codex', '--wb-sidebar': '#0e0f0f', '--wb-canvas': '#131414', '--wb-panel': '#161717', '--wb-raised': '#1c1d1d', '--wb-hover': '#232423', '--wb-selected': '#2a2b2a', '--wb-border': '#252626', '--wb-strong-border': '#6c6c67', '--wb-text': '#e8e4da', '--wb-muted': '#bab6ac', '--wb-meta': '#9f9b92', '--wb-accent': '#c9a46a', '--wb-accent-text': '#131414', '--wb-accent-fg': '#d4b47f' },
  nekomimi: { base: 'paper', '--wb-sidebar': '#f6eff1', '--wb-canvas': '#fcf8f9', '--wb-panel': '#f9f3f5', '--wb-raised': '#ffffff', '--wb-hover': '#f1e7eb', '--wb-selected': '#eadbe1', '--wb-border': '#ebdfe4', '--wb-strong-border': '#95858c', '--wb-text': '#2b2226', '--wb-muted': '#5b4e54', '--wb-meta': '#6c5f65', '--wb-accent': '#b4466c', '--wb-accent-text': '#ffffff', '--wb-accent-fg': '#9f3a5e' },
  midnight: { base: 'codex', '--wb-sidebar': '#08111f', '--wb-canvas': '#0b1526', '--wb-panel': '#0e192c', '--wb-raised': '#132036', '--wb-hover': '#18273f', '--wb-selected': '#1e2f4a', '--wb-border': '#1b2a42', '--wb-strong-border': '#5f7495', '--wb-text': '#e6eefb', '--wb-muted': '#b2c0d5', '--wb-meta': '#95a5bd', '--wb-accent': '#8fb4ff', '--wb-accent-text': '#0b1526', '--wb-accent-fg': '#a3c1ff' },
  cream:    { base: 'paper', '--wb-sidebar': '#f4efe6', '--wb-canvas': '#faf6ef', '--wb-panel': '#f6f1e9', '--wb-raised': '#fffdf9', '--wb-hover': '#efe8dc', '--wb-selected': '#e7dfd0', '--wb-border': '#e8e0d2', '--wb-strong-border': '#8d8576', '--wb-text': '#2e2822', '--wb-muted': '#5a5148', '--wb-meta': '#685e54', '--wb-accent': '#9a5a2e', '--wb-accent-text': '#ffffff', '--wb-accent-fg': '#8e5229' },
  cyber:    { base: 'codex', '--wb-sidebar': '#0b0910', '--wb-canvas': '#0f0d15', '--wb-panel': '#13101a', '--wb-raised': '#19151f', '--wb-hover': '#201b28', '--wb-selected': '#282131', '--wb-border': '#241e2d', '--wb-strong-border': '#6e6481', '--wb-text': '#ece8f4', '--wb-muted': '#bfb7ce', '--wb-meta': '#a39ab5', '--wb-accent': '#b388ff', '--wb-accent-text': '#0f0d15', '--wb-accent-fg': '#c3a1ff' },
};
