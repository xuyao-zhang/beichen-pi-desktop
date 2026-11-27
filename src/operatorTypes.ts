export type OperatorChoice = { id: string; label: string; description?: string };
export type OperatorQuestion = {
  id: string;
  header: string;
  question: string;
} & ({ kind: "text" } | { kind: "single" | "multi"; options: OperatorChoice[]; allowOther: boolean; minimum: number; maximum: number });

export type OperatorResponse = { id: string; choices: string[]; text?: string };
export type OperatorCard = {
  id: string;
  questions: OperatorQuestion[];
  status: "pending" | "answered" | "cancelled" | "timed_out" | "interrupted";
  source: "tool" | "grill";
  cause?: string;
  responses?: OperatorResponse[];
  createdAt: number;
  expiresAt: number;
  finishedAt?: number;
};

export type TodoItem = { id: string; content: string; status: "pending" | "in_progress" | "completed"; activeForm?: string };
export type WorkbenchOperatorView = {
  checklist: { revision: number; items: TodoItem[]; updatedAt: number | null };
  pending?: OperatorCard;
  latest: OperatorCard[];
  interview: { enabled: boolean; topic?: string };
};

export type WorkbenchOperatorApi = {
  view(): Promise<WorkbenchOperatorView>;
  answer(data: { id: string; responses: OperatorResponse[] }): Promise<OperatorCard>;
  cancel(data: { id: string }): Promise<OperatorCard>;
  onChange(listener: () => void): () => void;
};
