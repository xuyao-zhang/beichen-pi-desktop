import path from "node:path";
import { pathToFileURL } from "node:url";

const TOOLS = ["read", "grep", "find", "ls"];
const RECALL = "beichen_recall_tool_result";

function receiveSeed() {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("side_chat_boot_timeout")), 15_000);
    process.once("message", (request) => {
      clearTimeout(timer);
      if (request?.type !== "side_chat_seed") reject(new Error("side_chat_seed_invalid"));
      else resolve(request);
    });
    process.once("disconnect", () => {
      clearTimeout(timer);
      reject(new Error("side_chat_seed_unavailable"));
    });
  });
}

function replay(manager, entries, entryToMessages) {
  const ids = new Map();
  for (const entry of entries) {
    if (entry.type === "compaction") {
      const anchor = ids.get(entry.firstKeptEntryId) ?? manager.appendCustomEntry("beichen-side-chat-anchor");
      manager.appendCompaction(entry.summary, anchor, entry.tokensBefore, entry.details, entry.fromHook, entry.usage);
      continue;
    }
    if (entry.type === "branch_summary") {
      const leaf = manager.getLeafId();
      ids.set(entry.id, manager.branchWithSummary(leaf, entry.summary, entry.details, entry.fromHook, entry.usage));
      continue;
    }
    if (entry.type === "message" || entry.type === "custom_message") {
      for (const message of entryToMessages(entry)) ids.set(entry.id, manager.appendMessage(message));
    }
  }
}

async function main() {
  const seed = await receiveSeed();
  const { selection, entries } = seed;
  const { agentDir, bundle, contextExtension, scopeExtension } = seed.setup;
  if (!selection || !Array.isArray(entries) || ![agentDir, bundle, contextExtension, scopeExtension].every(path.isAbsolute)) {
    throw new Error("side_chat_seed_invalid");
  }
  const cwd = process.cwd();
  const pi = await import(pathToFileURL(bundle).href);
  const modelRuntime = await pi.ModelRuntime.create({
    authPath: path.join(agentDir, "auth.json"), modelsPath: path.join(agentDir, "models.json"), allowModelNetwork: false,
  });
  const model = modelRuntime.getModel(selection.provider, selection.modelId);
  if (!model || model.api !== selection.api || model.baseUrl !== selection.baseUrl) throw new Error("side_chat_model_unavailable");

  const manager = pi.SessionManager.inMemory(cwd);
  replay(manager, entries, pi.sessionEntryToContextMessages);
  const settings = pi.SettingsManager.inMemory(seed.settings ?? {});
  const tools = process.env.BEICHEN_CONTEXT_POLICY === "off" ? TOOLS : [...TOOLS, RECALL];
  const runtime = await pi.createAgentSessionRuntime(async (target) => {
    if (target.cwd !== cwd || target.sessionManager !== manager || target.agentDir !== agentDir) {
      throw new Error("side_chat_scope_fixed");
    }
    const services = await pi.createAgentSessionServices({
      cwd, agentDir, modelRuntime, settingsManager: settings,
      resourceLoaderOptions: {
        noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true,
        additionalExtensionPaths: [contextExtension, scopeExtension],
        appendSystemPrompt: [
          "Answer the current side question using the inherited conversation as background and the current project's read-only tools.",
          "The inherited history belongs to another active task. Only answer the side question. Do not continue actions discussed in the inherited history.",
        ],
      },
    });
    const session = await pi.createAgentSessionFromServices({
      services, sessionManager: manager, model, thinkingLevel: selection.thinkingLevel, tools,
    });
    return { ...session, services, diagnostics: services.diagnostics };
  }, { cwd, agentDir, sessionManager: manager });

  const { session } = runtime;
  const scoped = session.getAllTools().filter(({ name, sourceInfo }) => TOOLS.includes(name) && sourceInfo?.source !== "builtin");
  if (session.sessionFile || session.sessionId === seed.parentSessionId ||
      session.model?.provider !== selection.provider || session.model?.id !== selection.modelId || session.thinkingLevel !== selection.thinkingLevel ||
      scoped.length !== TOOLS.length || session.getAllTools().some(({ name }) => !tools.includes(name))) {
    throw new Error("side_chat_boot_scope_invalid");
  }
  process.send?.({ type: "side_chat_ready", id: session.sessionId });
  await pi.runRpcMode(runtime);
}

try {
  await main();
} catch (error) {
  const safe = typeof error?.message === "string" && /^side_chat_[a-z_]+$/.test(error.message) ? error.message : "side_chat_boot_failed";
  process.send?.({ type: "side_chat_boot_error", issue: safe });
  process.exitCode = 1;
  if (process.connected) process.disconnect();
}
