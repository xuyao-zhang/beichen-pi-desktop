export function suggestionInstruction(tag?: string): string;
export function nativeText(value: unknown): string;
export function parseSuggestion(value: unknown, tag?: string): { text: string; visible: string } | undefined;
export function visibleMessageText(value: unknown, tag?: string, live?: boolean): string;
export function withoutSuggestion<T>(value: T, tag?: string): T;
