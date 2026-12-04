import type { Locale } from "../types";

export interface WelcomeStudioCanvasProps {
  locale: Locale;
  cwd: string;
  branch?: string;
  modelReady: boolean;
  onOpenSettings: (tab: string) => void;
  onPrompt: (text: string) => void;
}

/** Phase 4.0 stub (owned exclusively by w4-skills-craft). */
export function WelcomeStudioCanvas(_props: WelcomeStudioCanvasProps) {
  return null;
}

export default WelcomeStudioCanvas;
