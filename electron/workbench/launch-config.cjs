"use strict";

// Fail-closed launch configuration for Pi children started from a window.
//
// A window may change only the fields its controls offer, with values the
// app knows. An unknown surface or route tier would otherwise reach the Pi
// argument builder's general branch and start Pi with built-in edit and write
// tools but without the permission extension that gates them.

const SURFACES = new Set(["codex", "chatgpt"]);
const ROUTE_TIERS = new Set(["full", "light"]);
const THINKING = new Set(["off", "minimal", "low", "medium", "high", "xhigh"]);
const FIELDS = new Set(["cwd", "surface", "profile", "routeTier", "provider", "modelId", "thinkingLevel", "contextPolicy",
  "contextTargetTokens", "permissionMode", "composerSuggestions"]);

function refused(field) {
  return Object.assign(new Error(`启动配置无效：${field} · Invalid launch setting: ${field}`), { code: "launch_config_invalid" });
}

// A provider or model name is passed to Pi as an argument value; it must never look like a flag.
function argumentValue(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 200 && !value.startsWith("-") && !/[\u0000-\u001f]/.test(value);
}

/** Throws unless every field of a window's restart request is one it may set, with a known value. */
function validateRendererRestartPatch(patch) {
  if (patch === undefined || patch === null) return {};
  if (typeof patch !== "object" || Array.isArray(patch)) throw refused("patch");
  for (const [key, value] of Object.entries(patch)) {
    if (!FIELDS.has(key)) throw refused(key);
    if (key === "surface" && !SURFACES.has(value)) throw refused(key);
    if (key === "routeTier" && !ROUTE_TIERS.has(value)) throw refused(key);
    if (key === "thinkingLevel" && !THINKING.has(value)) throw refused(key);
    if ((key === "provider" || key === "modelId" || key === "profile") && !argumentValue(value)) throw refused(key);
    if (key === "cwd" && (typeof value !== "string" || !value || value.length > 4096 || /[\u0000]/.test(value))) throw refused(key);
    if (key === "composerSuggestions" && typeof value !== "boolean") throw refused(key);
  }
  return patch;
}

/** True when a configuration may start Pi with tools: the Code workbench route or a known tool-less route. */
function knownRoute(config) {
  return SURFACES.has(config?.surface) && ROUTE_TIERS.has(config?.routeTier);
}

module.exports = { validateRendererRestartPatch, knownRoute };
