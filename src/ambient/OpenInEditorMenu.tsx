import type { Locale } from "../types.ts";

export interface OpenInEditorMenuProps {
  locale: Locale;
  path?: string;
  line?: number;
  column?: number;
}

export default function OpenInEditorMenu(_props: OpenInEditorMenuProps) {
  return null;
}
