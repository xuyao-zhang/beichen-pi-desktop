import type { Translate } from "../App";
import type { DeferredTranslate } from "../app/deferredCopy";
import type { WorkbenchPermissionMode } from "../permissionTypes";
import type { WebToolsSettingsApi } from "../webToolsSettingsTypes";
import type {
  ContextPolicy, CustomApiInfo, CustomApiInput, Locale, ModelInfo, PerformanceProfile, PiCommandInfo, ProfileId, ProviderInfo,
  VisualTheme, WindowConfig,
} from "../types";

/** What App.tsx hands the Settings center. Everything here already existed in the shell; Settings only moved it. */
export interface SettingsPanelProps {
  open: boolean;
  onClose: () => void;
  /** A page id or an old tab id (performance, context, safety, web, guide), see SETTINGS_ALIASES. */
  activeTab: string;
  setActiveTab: (tab: string) => void;
  config: WindowConfig;
  profiles: PerformanceProfile[];
  providers: ProviderInfo[];
  selectedProvider: string;
  setSelectedProvider: (provider: string) => void;
  /** Whether the person has chosen a provider in the list; the app keeps it so it survives leaving the page. */
  providerPicked?: boolean;
  onPickProvider?: () => void;
  authMode: "api" | "subscription";
  setAuthMode: (mode: "api" | "subscription") => void;
  models: ModelInfo[];
  selectedModel: string;
  setSelectedModel: (model: string) => void;
  customApis: CustomApiInfo[];
  customApiFormOpen?: boolean;
  commands: PiCommandInfo[];
  busy: boolean;
  onPickDirectory: () => void;
  onNewWindow: () => void;
  onConnect: () => void;
  onLogout: () => void;
  onApplyModel: () => void;
  onSaveCustomApi: (input: CustomApiInput) => Promise<boolean>;
  onDeleteCustomApi: (providerId: string) => Promise<boolean>;
  onProfile: (profile: ProfileId) => void;
  onContextPolicy: (policy: ContextPolicy) => void;
  onContextTarget: (tokens: number) => void;
  onInsertCommand: (command: PiCommandInfo) => void;
  onOpenPluginRoot: () => void;
  locale: Locale;
  theme: VisualTheme;
  t: Translate;
  /** Applies a theme without animating every colour in between. */
  onTheme: (theme: string) => void;
  appVersion?: string;
  platform?: string;
  /** This window's thinking level and the levels its model offers. */
  thinkingLevel?: string;
  thinkingOptions?: string[];
  onThinking?: (level: string) => void;
  /** The permission mode of this window; choosing one here also makes it the remembered default. */
  permissionMode?: WorkbenchPermissionMode;
  onPermissionMode?: (mode: WorkbenchPermissionMode) => void;
  /** Next-step suggestions (present only when the composer assist is available). */
  composerSuggestions?: boolean;
  onComposerSuggestions?: (enabled: boolean) => void;
  /** Web tools for the current session (absent before a full session is open). */
  webSettings?: WebToolsSettingsApi;
  webScopeKey?: string;
  /** Pane arrangement of this workspace. */
  layout?: { navigation: boolean; inspector: boolean; inspectorSide: "start" | "end" };
  onLayout?: (patch: { navigation?: boolean; inspector?: boolean; inspectorSide?: "start" | "end" }) => void;
  onResetLayout?: () => void;
  /** Opens Customize › Plugins (the home of plugins); without it Settings shows its own Plugins page. */
  onOpenCustomize?: () => void;
  /** Runs the first-run setup again. */
  onRunSetup?: () => void;
}

export interface SettingsPageProps extends SettingsPanelProps {
  tt: DeferredTranslate;
  mac: boolean;
}
