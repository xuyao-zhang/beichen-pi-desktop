export type ComposerSuggestion = { id: string; text: string };
export type ComposerAssistView = { projectionTag: string; suggestion: ComposerSuggestion | null };
export type TranscriptSelection = { entryId: string; text: string; offset: number };
export type TranscriptQuote = TranscriptSelection & { revision: string; role: "assistant" | "user"; receipt: string };
export type ComposerAssistApi = {
  view(): Promise<ComposerAssistView>;
  quote(input: TranscriptSelection): Promise<TranscriptQuote>;
  onChanged(listener: () => void): () => void;
};
