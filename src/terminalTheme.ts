/** Terminal palettes for Warm Obsidian and Parchment, kept in a plain module so contrast can be tested. */
export type TerminalTone = "charcoal" | "parchment";

export function terminalTheme(tone: TerminalTone) {
  return tone === "parchment"
    ? { background: "#f8f4e9", foreground: "#362c23", cursor: "#9b553b", selectionBackground: "#dfcbbb",
      black: "#423b33", red: "#a43b35", green: "#4e7040", yellow: "#85611e", blue: "#4a638b", magenta: "#876382", cyan: "#3a7170",
      white: "#eee5d3", brightBlack: "#73655a" }
    : { background: "#1b1917", foreground: "#ebe2d3", cursor: "#d89577", selectionBackground: "#4d3e35",
      black: "#211e1b", red: "#cc7e73", green: "#a0ab7d", yellow: "#d0ac70", blue: "#91a4bd", magenta: "#c38da8", cyan: "#84a8a0",
      white: "#e6dece", brightBlack: "#a79b89" };
}
