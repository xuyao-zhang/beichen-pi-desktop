import { useCallback, useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import type { Translate } from "../../App";
import type { CustomApiInfo, CustomApiInput, Locale, ModelInfo, ProviderInfo, WindowConfig } from "../../types";
import type { ModelAccessContext } from "./modelAccessActions";

export function useModelAccess({
  locale,
  t,
  configRef,
  setConfig,
  settingsOpen,
  firstRunOpen,
  settingsTab,
  setSettingsOpen,
  switching,
  setSwitching,
  isStreaming,
  thinkingLevel,
  setThinkingLevel,
  setAvailableThinkingLevels,
  loadEngineState,
  setToast,
}: {
  locale: Locale;
  t: Translate;
  configRef: RefObject<WindowConfig | null>;
  setConfig: Dispatch<SetStateAction<WindowConfig | null>>;
  settingsOpen: boolean;
  firstRunOpen: boolean;
  settingsTab: string;
  setSettingsOpen: Dispatch<SetStateAction<boolean>>;
  switching: boolean;
  setSwitching: Dispatch<SetStateAction<boolean>>;
  isStreaming: boolean;
  thinkingLevel: string;
  setThinkingLevel: Dispatch<SetStateAction<string>>;
  setAvailableThinkingLevels: Dispatch<SetStateAction<string[]>>;
  loadEngineState: () => Promise<void>;
  setToast: Dispatch<SetStateAction<string | null>>;
}) {
  const [customApis, setCustomApis] = useState<CustomApiInfo[]>([]);
  const [authMode, setAuthMode] = useState<"api" | "subscription">("subscription");
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [selectedProvider, setSelectedProvider] = useState("");
  const [pickedAuthModes, setPickedAuthModes] = useState<Record<"api" | "subscription", boolean>>({ api: false, subscription: false });
  const providerPicked = pickedAuthModes[authMode];
  const [providerModels, setProviderModels] = useState<ModelInfo[]>([]);
  const [selectedModel, setSelectedModel] = useState("");

  const loadProviders = useCallback(async () => {
    const next = await window.beichen.listProviders();
    setProviders(next);
    const current = configRef.current?.provider;
    const subscriptionDefault = next.find((provider) => provider.id === "openai-codex") || next.find((provider) => provider.oauth?.isSubscription);
    const apiDefault = next.find((provider) => provider.id === current) || next.find((provider) => provider.apiKey);
    setSelectedProvider((value) => value || (authMode === "subscription" ? subscriptionDefault?.id : apiDefault?.id) || "");
  }, [authMode, configRef]);

  useEffect(() => {
    if (!settingsOpen && !firstRunOpen) {
      setPickedAuthModes({ api: false, subscription: false });
      return;
    }
    // Only fetch providers when Models tab or First Run is open (avoids blocking cold Ctrl+, GeneralPage open!).
    if (settingsTab === "models" || firstRunOpen) {
      void loadProviders();
    }
  }, [settingsOpen, firstRunOpen, settingsTab, loadProviders]);

  useEffect(() => {
    if (!providers.length) return;
    const eligible = providers.filter((provider) =>
      provider.ready || (authMode === "subscription" ? provider.oauth?.isSubscription : Boolean(provider.apiKey)),
    );
    if (!eligible.some((provider) => provider.id === selectedProvider)) {
      const preferred =
        eligible.find((provider) => provider.id === configRef.current?.provider) ||
        eligible.find((provider) => provider.ready) ||
        eligible.find((provider) => provider.id === "openai-codex") ||
        eligible[0];
      setSelectedProvider(preferred?.id || "");
    }
  }, [authMode, configRef, providers, selectedProvider]);

  useEffect(() => {
    if (!selectedProvider) {
      setProviderModels([]);
      setSelectedModel("");
      return;
    }
    void window.beichen.listModels(selectedProvider).then((models) => {
      setProviderModels(models);
      const current = configRef.current;
      setSelectedModel((value) => {
        if (value && models.some((model) => model.id === value)) return value;
        if (current?.provider === selectedProvider && current.modelId && models.some((model) => model.id === current.modelId)) return current.modelId;
        return models[0]?.id || "";
      });
    });
  }, [configRef, selectedProvider]);

  const ctxRef = useRef<ModelAccessContext>({} as ModelAccessContext);
  ctxRef.current = {
    locale, t, configRef, setConfig, setCustomApis, authMode, setAuthMode, selectedProvider, setSelectedProvider,
    selectedModel, setSelectedModel, setSettingsOpen, switching, setSwitching, isStreaming, thinkingLevel,
    setThinkingLevel, setAvailableThinkingLevels, loadEngineState, loadProviders, setToast,
  };

  const connectProvider = useCallback(async () => (await import("./modelAccessActions")).connectProviderAction(ctxRef.current), []);
  const logoutProvider = useCallback(async () => (await import("./modelAccessActions")).logoutProviderAction(ctxRef.current), []);
  const changeRuntimeModel = useCallback(async (provider: string, modelId: string) =>
    (await import("./modelAccessActions")).changeRuntimeModelAction(ctxRef.current, provider, modelId), []);
  const changeRuntimeThinking = useCallback(async (level: string) =>
    (await import("./modelAccessActions")).changeRuntimeThinkingAction(ctxRef.current, level), []);
  const applySelectedModel = useCallback(async () => {
    const { selectedProvider: provider, selectedModel: model } = ctxRef.current;
    if (!provider || !model) return;
    if (await changeRuntimeModel(provider, model)) setSettingsOpen(false);
  }, [changeRuntimeModel, setSettingsOpen]);
  const saveCustomApi = useCallback(async (input: CustomApiInput) =>
    (await import("./modelAccessActions")).saveCustomApiAction(ctxRef.current, input), []);
  const removeCustomApi = useCallback(async (providerId: string) =>
    (await import("./modelAccessActions")).removeCustomApiAction(ctxRef.current, providerId), []);

  return {
    customApis,
    setCustomApis,
    authMode,
    setAuthMode,
    providers,
    selectedProvider,
    setSelectedProvider,
    providerPicked,
    onPickProvider: () => setPickedAuthModes((current) => (current[authMode] ? current : { ...current, [authMode]: true })),
    providerModels,
    selectedModel,
    setSelectedModel,
    loadProviders,
    connectProvider,
    logoutProvider,
    changeRuntimeModel,
    changeRuntimeThinking,
    applySelectedModel,
    saveCustomApi,
    removeCustomApi,
  };
}
