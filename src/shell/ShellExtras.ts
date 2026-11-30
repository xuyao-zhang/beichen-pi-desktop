// The title bar's late-loading extras, as one chunk so the entry bundle pays for a single name: the brand star (owner content,
// src/shell/ShellStar.tsx) and the hover hints that replace native title tooltips (src/shell/titleTips.ts, which turns itself
// on when it loads).
import "./titleTips";

export { default } from "./ShellStar";
