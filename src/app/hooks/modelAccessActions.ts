import type { Dispatch, RefObject, SetStateAction } from "react";
import type { Translate } from "../../App";
import { describeRunError } from "../../sessionControlsState";
import type { CustomApiInfo, CustomApiInput, Locale, WindowConfig } from "../../types";
import { friendlyModelError, sortThinkingLevels } from "./appHelpers";

export interface ModelAccessContext {
  locale: Locale;
  t: Translate;
  configRef: RefObject<WindowConfig | null>;
  setConfig: Dispatch<SetStateAction<WindowConfig | null>>;
  setCustomApis: Dispatch<SetStateAction<CustomApiInfo[]>>;
  authMode: "api" | "subscription";
  setAuthMode: Dispatch<SetStateAction<"api" | "subscription">>;
  selectedProvider: string;
  setSelectedProvider: Dispatch<SetStateAction<string>>;
  selectedModel: string;
  setSelectedModel: Dispatch<SetStateAction<string>>;
  setSettingsOpen: Dispatch<SetStateAction<boolean>>;
  switching: boolean;
  setSwitching: Dispatch<SetStateAction<boolean>>;
  isStreaming: boolean;
  thinkingLevel: string;
  setThinkingLevel: Dispatch<SetStateAction<string>>;
  setAvailableThinkingLevels: Dispatch<SetStateAction<string[]>>;
  loadEngineState: () => Promise<void>;
  loadProviders: () => Promise<void>;
  setToast: Dispatch<SetStateAction<string | null>>;
}

export async function connectProviderAction(ctx: ModelAccessContext) {
  if (!ctx.selectedProvider) return;
  ctx.setSwitching(true);
  try {
    await window.beichen.login(ctx.selectedProvider, ctx.authMode === "subscription" ? "oauth" : "api_key");
    await ctx.loadProviders();
    ctx.setToast("接入已完成");
  } catch (error) {
    ctx.setToast(error instanceof Error ? error.message : "接入失败");
  } finally {
    ctx.setSwitching(false);
  }
}

export async function logoutProviderAction(ctx: ModelAccessContext) {
  if (!ctx.selectedProvider) return;
  await window.beichen.logout(ctx.selectedProvider);
  await ctx.loadProviders();
  ctx.setToast("已断开此服务商");
}

export async function changeRuntimeModelAction(ctx: ModelAccessContext, provider: string, modelId: string) {
  if (!provider || !modelId || ctx.switching || ctx.isStreaming) return false;
  if (provider === ctx.configRef.current?.provider && modelId === ctx.configRef.current?.modelId) return true;
  ctx.setSwitching(true);
  try {
    const result = await window.beichen.setModel(provider, modelId);
    const nextModel = result.model;
    const merged: WindowConfig = {
      ...ctx.configRef.current!,
      provider: nextModel?.provider || provider,
      modelId: nextModel?.id || modelId,
      thinkingLevel: result.thinkingLevel,
    };
    ctx.configRef.current = merged;
    ctx.setConfig(merged);
    ctx.setThinkingLevel(result.thinkingLevel);
    ctx.setAvailableThinkingLevels(sortThinkingLevels(result.levels || ["off"]));
    ctx.setSelectedProvider(merged.provider || "");
    ctx.setSelectedModel(merged.modelId || "");
    await ctx.loadEngineState();
    return true;
  } catch (error) {
    ctx.setToast(friendlyModelError(describeRunError(error, ctx.locale), ctx.locale));
    return false;
  } finally {
    ctx.setSwitching(false);
  }
}

export async function changeRuntimeThinkingAction(ctx: ModelAccessContext, level: string) {
  if (!level || level === ctx.thinkingLevel || ctx.switching || ctx.isStreaming) return;
  ctx.setSwitching(true);
  try {
    const result = await window.beichen.setThinking(level);
    ctx.setThinkingLevel(result.level);
    ctx.setAvailableThinkingLevels(sortThinkingLevels(result.levels || ["off"]));
    if (ctx.configRef.current) {
      const merged = { ...ctx.configRef.current, thinkingLevel: result.level };
      ctx.configRef.current = merged;
      ctx.setConfig(merged);
    }
  } catch (error) {
    ctx.setToast(friendlyModelError(describeRunError(error, ctx.locale), ctx.locale));
  } finally {
    ctx.setSwitching(false);
  }
}

export async function saveCustomApiAction(ctx: ModelAccessContext, input: CustomApiInput) {
  if (ctx.switching || ctx.isStreaming) return false;
  ctx.setSwitching(true);
  try {
    const result = await window.beichen.saveCustomApi(input);
    ctx.configRef.current = result.config;
    ctx.setConfig(result.config);
    ctx.setCustomApis(result.customApis);
    ctx.setAuthMode("api");
    ctx.setSelectedProvider(result.providerId);
    ctx.setSelectedModel(result.modelId);
    await ctx.loadEngineState();
    await ctx.loadProviders();
    ctx.setSelectedProvider(result.providerId);
    ctx.setSelectedModel(result.modelId);
    ctx.setToast(ctx.t("customApiSaved"));
    return true;
  } catch (error) {
    ctx.setToast(error instanceof Error ? error.message : "自定义 API 保存失败");
    return false;
  } finally {
    ctx.setSwitching(false);
  }
}

export async function removeCustomApiAction(ctx: ModelAccessContext, providerId: string) {
  if (ctx.switching || ctx.isStreaming) return false;
  ctx.setSwitching(true);
  try {
    const result = await window.beichen.deleteCustomApi(providerId);
    ctx.configRef.current = result.config;
    ctx.setConfig(result.config);
    ctx.setCustomApis(result.customApis);
    await ctx.loadEngineState();
    await ctx.loadProviders();
    ctx.setSelectedProvider(result.config.provider || "");
    ctx.setSelectedModel(result.config.modelId || "");
    ctx.setToast(ctx.t("customApiDeleted"));
    return true;
  } catch (error) {
    ctx.setToast(error instanceof Error ? error.message : "自定义 API 删除失败");
    return false;
  } finally {
    ctx.setSwitching(false);
  }
}
