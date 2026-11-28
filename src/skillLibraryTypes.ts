export type SkillChoice = { id: string; version: string };
export type SkillMetadata = {
  name: string;
  description: string;
  modelVisible: boolean;
  userInvocable: boolean;
};
export type SkillDescriptor = SkillChoice & SkillMetadata & {
  kind: "agents" | "claude" | "pack" | "snapshot";
  source: string;
  bytes: number;
  effective?: boolean;
  shadowedBy?: string;
};
export type SkillLibraryView = {
  policy: { enabled: boolean; revision: number };
  skills: SkillDescriptor[];
  imports: { id: string; title: string; revision: number; source: string; vendor: string }[];
  issues: { source: string; code: string }[];
  runAvailable: boolean;
  sharingAvailable: boolean;
};
export type SkillPreview = { skill: SkillDescriptor; body: string; resources: string[] };
export type SkillPackPreview = {
  token: string;
  filename: string;
  skills: (SkillMetadata & { version: string; bytes: number; fileCount: number })[];
};
export type SkillLibraryApi = {
  view(): Promise<SkillLibraryView>;
  setProject(input: { enabled: boolean; revision: number }): Promise<SkillLibraryView["policy"]>;
  adopt(input: { id: string; revision: number }): Promise<SkillDescriptor>;
  open(input: SkillChoice): Promise<SkillPreview>;
  previewImport(): Promise<SkillPackPreview | undefined>;
  import(input: { token: string }): Promise<SkillDescriptor[]>;
  cancelImport(input: { token: string }): Promise<boolean>;
  export(input: { choices: SkillChoice[] }): Promise<{ filename: string; bytes: number } | undefined>;
  run(input: SkillChoice & { question: string }): Promise<{ id: string; text: string }>;
  stop(): Promise<boolean>;
};
