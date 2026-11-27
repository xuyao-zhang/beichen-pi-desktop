import { pathToFileURL } from "node:url";

export async function configuredBrowserModels(runtime, sdkBundle) {
  const { AgentSession } = await import(pathToFileURL(sdkBundle).href);
  // The pinned Pi getter reads the public model descriptor. The bundled SDK
  // supports the same capability check outside Electron's archive loader.
  const thinkingLevels = AgentSession.prototype.getAvailableThinkingLevels;
  return runtime.getAvailableSnapshot().map((model) => ({
    provider: model.provider, modelId: model.id, label: `${model.provider} · ${model.name || model.id}`,
    thinkingLevels: thinkingLevels.call({ model }),
  }));
}
