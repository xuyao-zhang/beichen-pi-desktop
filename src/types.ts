import type { WorkbenchPermissionMode } from "./permissionTypes";
import type { PdfPageEvidence } from "../electron/documents/contracts";

export type SurfaceMode = "chatgpt" | "codex";
export type ProfileId = "codex" | "benchmark" | "efficiency" | "ultra" | "quantum" | "ghost";
export type VisualTheme = "codex" | "paper" | "ink" | "cyber" | "wuxia" | "nekomimi" | "cream" | "midnight";
export type Locale = "zh" | "en";
export type RouteTier = "full" | "light";
export type ContextPolicy = "auto" | "on" | "off";
export type CustomApiProtocol = "openai-completions" | "openai-responses" | "anthropic-messages" | "google-generative-ai";
export type CustomThinkingFormat = "auto" | "openai" | "openrouter" | "deepseek" | "qwen";

export interface PerformanceProfile {
  id: ProfileId;
  /** English name (Balanced, Thorough, Quiet…); `labels` has both languages. */
  label: string;
  labels?: { zh: string; en: string };
  subtitle: string;
  subtitles?: { zh: string; en: string };
  recommendedThinking: string;
  silent: boolean;
  contextMode: string;
  hidden?: boolean;
}

export interface WindowConfig {
  cwd: string;
  surface: SurfaceMode;
  profile: ProfileId;
  routeTier: RouteTier;
  provider?: string;
  modelId?: string;
  thinkingLevel?: string;
  contextPolicy: ContextPolicy;
  contextTargetTokens: number;
  permissionMode?: WorkbenchPermissionMode;
  /** Opt-in next-step suggestions from the verified suffix of a completed reply. */
  composerSuggestions?: boolean;
}

export interface ContextReport {
  v: 1;
  run: number;
  estimatedBefore: number;
  estimatedAfter: number;
  targetTokens: number;
  contextWindow: number;
  compactedResults: number;
  omittedThinkingBlocks: number;
  overBudget: boolean;
}

export interface BootstrapData {
  appVersion: string;
  config: WindowConfig;
  profiles: PerformanceProfile[];
  customApis: CustomApiInfo[];
  securityNoticeAccepted: boolean;
  starSeen: boolean;
  /** The first-run setup has not been completed on this profile. */
  firstRunPending?: boolean;
  platform: string;
  initialWorkbenchReview?: { tab: "files" | "changes"; path?: string };
  visualThemeOverride?: VisualTheme;
  localeOverride?: Locale;
  /** The window reloaded after its renderer crashed or hung; the session kept running. */
  rendererRecovered?: { reason: string; at: number };
  settingsTabOverride?: string;
  tokenPanelOverride?: boolean;
  customApiFormOverride?: boolean;
  modelControlOverride?: boolean;
  modelControlSubmenuOverride?: "model" | "thinking";
  sidebarCollapsedOverride?: boolean;
  searchOpenOverride?: boolean;
}

export interface CustomApiInfo {
  providerId: string;
  name: string;
  baseUrl: string;
  api: CustomApiProtocol;
  modelId: string;
  modelName: string;
  contextWindow: number;
  maxTokens: number;
  reasoning: boolean;
  imageInput: boolean;
  extendedThinking: boolean;
  thinkingFormat: CustomThinkingFormat;
  supportsDeveloperRole: boolean;
  authHeader: boolean;
  useApiKey: boolean;
  hasApiKey: boolean;
  updatedAt: number;
}

export interface CustomApiInput extends Omit<CustomApiInfo, "providerId" | "hasApiKey" | "updatedAt"> {
  providerId?: string;
  apiKey?: string;
}

export interface ContentBlock {
  type: string;
  text?: string;
  thinking?: string;
  name?: string;
  id?: string;
  arguments?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface AgentMessage {
  role: "user" | "assistant" | "toolResult" | string;
  content: string | ContentBlock[];
  timestamp?: number;
  model?: string;
  provider?: string;
  stopReason?: string;
  usage?: MessageUsage;
  [key: string]: unknown;
}

export interface MessageUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cacheWrite1h?: number;
  reasoning?: number;
  totalTokens: number;
  cost: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    total: number;
  };
}

export interface SessionStats {
  sessionFile?: string;
  sessionId: string;
  userMessages: number;
  assistantMessages: number;
  toolCalls: number;
  toolResults: number;
  totalMessages: number;
  tokens: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    total: number;
  };
  cost: number;
  contextUsage?: {
    tokens: number | null;
    contextWindow: number;
    percent: number | null;
  };
}

export interface ProviderInfo {
  id: string;
  name: string;
  ready: boolean;
  authSource?: string;
  apiKey: { name: string; canLogin: boolean } | null;
  oauth: { name: string; loginLabel: string; isSubscription: boolean } | null;
  modelCount: number;
}

export interface ModelInfo {
  id: string;
  provider: string;
  name: string;
  reasoning: boolean;
  input: string[];
  contextWindow?: number;
  maxTokens?: number;
}

export interface SessionInfo {
  path: string;
  id: string;
  title: string;
  cwd: string;
  updatedAt: number;
}

export type WorkbenchSessionColor = "clay" | "olive" | "ochre" | "slate";

export interface WorkbenchSession extends SessionInfo {
  parentSessionId?: string;
  forkEntryId?: string;
  workspaceId?: string;
  pinned: boolean;
  archived: boolean;
  color?: WorkbenchSessionColor;
}

export type WorkbenchSessionPatch = Partial<Pick<WorkbenchSession, "title" | "pinned" | "archived">> & {
  color?: WorkbenchSessionColor | null;
};

export interface WorkbenchSessionNode {
  id: string;
  parentId: string | null;
  timestamp: string;
  role: string;
  text: string;
  messageTimestamp?: number;
}

export interface WorkbenchSessionTree {
  sessionId: string;
  leafId: string | null;
  nodes: WorkbenchSessionNode[];
}

export interface WorkbenchTask {
  id: string;
  sessionId?: string;
  title: string;
  cwd: string;
  updatedAt: number;
  state: "idle" | "queued" | "running" | "awaiting_input" | "completed" | "failed" | "cancelled";
  missionState?: import("./missionTypes").MissionTaskState;
  activeTool?: string;
  artifactCount?: number;
  progress?: { completed: number; total: number };
  missionId?: string;
  missionTitle?: string;
  kind?: string;
  reason?: string;
  startedAt?: number;
  finishedAt?: number;
  run?: import("./missionTypes").MissionRun;
}

export interface WorkbenchWorktree {
  workspaceId: string;
  cwd: string;
  repository: string;
  branch: string;
  targetRef: string;
  baseCommit: string;
  title: string;
  sessionId: string;
  entryId: string;
  phase: string;
  createdAt: string | number;
  ownerSessionId?: string;
}

export interface WorkbenchWorktreeStatus extends WorkbenchWorktree {
  exists: boolean;
  registered: boolean;
  branchMatches: boolean;
  locked?: boolean;
  head?: string;
  clean: boolean;
  merged: boolean;
  staged?: number;
  unstaged?: number;
  untracked?: number;
  ignored?: number;
  conflicts?: number;
}

export interface PiCommandInfo {
  name: string;
  description?: string;
  source: "extension" | "prompt" | "skill" | string;
  location?: string;
  path?: string;
}

export type Attachment = {
  kind: "image";
  name: string;
  mimeType: string;
  data: string;
  previewUrl: string;
} | { kind: "pdf"; name: string; scope: string; evidence: PdfPageEvidence };

export interface ToolRun {
  id: string;
  name: string;
  args?: unknown;
  partial?: unknown;
  result?: unknown;
  status: "running" | "done" | "error" | "unreported";
  startedAt?: number;
  endedAt?: number;
}

export interface AuthPromptRequest {
  id: string;
  providerId: string;
  prompt: {
    type: "text" | "secret" | "select" | "manual_code";
    message: string;
    placeholder?: string;
    options?: Array<{ id: string; label: string; description?: string }>;
  };
}

export interface ExtensionDialog {
  type: "extension_ui_request";
  id: string;
  method: "select" | "confirm" | "input" | "editor" | string;
  title?: string;
  message?: string;
  options?: string[];
  placeholder?: string;
  value?: string;
  prefill?: string;
  [key: string]: unknown;
}
