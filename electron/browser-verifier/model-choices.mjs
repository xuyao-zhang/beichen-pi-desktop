import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

let compatiblePi;
function thinkingOptions() {
  return compatiblePi ??= import(pathToFileURL(join(dirname(
    findPackageJSON("@earendil-works/pi-ai", import.meta.resolve("@earendil-works/pi-coding-agent")),
  ), "dist", "compat.js")).href);
}

export async function configuredBrowserModels(runtime) {
  const { getSupportedThinkingLevels } = await thinkingOptions();
  return runtime.getAvailableSnapshot().map((model) => ({
    provider: model.provider, modelId: model.id, label: `${model.provider} · ${model.name || model.id}`,
    thinkingLevels: getSupportedThinkingLevels(model),
  }));
}
