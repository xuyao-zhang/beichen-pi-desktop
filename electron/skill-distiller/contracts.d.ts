export interface DistilledParameter {
  placeholder: string;
  label: string;
  example: string;
}

export interface DistilledPitfall {
  symptom: string;
  avoidance: string;
  tool?: string;
}

export interface DistilledStep {
  index: number;
  kind: "inspect" | "edit" | "verify" | "command" | "other";
  summary: string;
  target?: string;
}

export interface SkillValidationResult {
  valid: boolean;
  errors: string[];
  metadata?: {
    name: string;
    description: string;
    modelVisible: boolean;
    userInvocable: boolean;
  };
  version?: string;
  bytes?: number;
}

export interface SkillEligibilitySummary {
  eligible: boolean;
  reason: string;
  turnId: string;
  sessionId: string;
  suggestedSlug: string;
  suggestedTitle: string;
  stepCount: number;
  prunedRetries: number;
  pitfallCount: number;
  estimatedCompressionRatio: number;
  verified: boolean;
}

export interface DistilledSkillResult {
  ok: boolean;
  slug: string;
  title: string;
  description: string;
  markdown: string;
  rawTokens: number;
  distilledTokens: number;
  compressionRatio: number;
  prunedRetries: number;
  totalToolCalls: number;
  keptSteps: number;
  steps: DistilledStep[];
  pitfalls: DistilledPitfall[];
  parameters: DistilledParameter[];
  validation: SkillValidationResult;
  packJson?: string;
  packSha256?: string;
  packFilename?: string;
  sessionId?: string;
  turnId?: string;
  polished?: boolean;
}

export interface SaveSkillInput {
  slug: string;
  title: string;
  markdown: string;
  scope: "user" | "project";
}

export interface SaveSkillResult {
  ok: boolean;
  slug: string;
  scope: "user" | "project";
  filePath: string;
  version: string;
  savedToLibrary: boolean;
  packJson: string;
  packFilename: string;
  validation: SkillValidationResult;
}
