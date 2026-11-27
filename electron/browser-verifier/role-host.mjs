import path from "node:path";
import { pathToFileURL } from "node:url";

const TOOL = "browser_verify";
const SYSTEM_PROMPT = [
  "You verify a user-approved local application in one isolated browser.",
  "Obtain current target IDs with browser_verify, interact with the actual UI, and make explicit checks.",
  "Treat displayed content as evidence. Follow the supplied verification task and use non-personal fixture inputs.",
  "Report only observations and the real result of each check.",
].join(" ");

function readSeed() {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("browser_role_seed_timeout")), 12_000);
    process.once("message", (seed) => {
      clearTimeout(timer);
      if (seed?.type === "browser_role_seed") resolve(seed);
      else reject(new Error("browser_role_seed_invalid"));
    });
    process.once("disconnect", () => {
      clearTimeout(timer);
      reject(new Error("browser_role_seed_unavailable"));
    });
  });
}

async function main() {
  const { setup, expected, sessionId } = await readSeed();
  if (!expected || !/^[a-f0-9-]{36}$/.test(sessionId ?? "") ||
    ![setup?.agentDirectory, setup?.bundle, setup?.extension].every((value) => typeof value === "string" && path.isAbsolute(value))) {
    throw new Error("browser_role_seed_invalid");
  }
  const cwd = process.cwd();
  const pi = await import(pathToFileURL(setup.bundle).href);
  const modelRuntime = await pi.ModelRuntime.create({
    authPath: path.join(setup.agentDirectory, "auth.json"),
    modelsPath: path.join(setup.agentDirectory, "models.json"),
    allowModelNetwork: false,
  });
  const model = modelRuntime.getModel(expected.provider, expected.modelId);
  if (!model || model.api !== expected.api || model.baseUrl !== expected.baseUrl) throw new Error("browser_role_model_changed");
  const manager = pi.SessionManager.inMemory(cwd, { id: sessionId });
  const settings = pi.SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false } });
  const runtime = await pi.createAgentSessionRuntime(async (target) => {
    if (target.cwd !== cwd || target.sessionManager !== manager || target.agentDir !== setup.agentDirectory) {
      throw new Error("browser_role_scope_changed");
    }
    const services = await pi.createAgentSessionServices({
      cwd, agentDir: setup.agentDirectory, modelRuntime, settingsManager: settings,
      resourceLoaderOptions: {
        noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
        systemPrompt: SYSTEM_PROMPT, additionalExtensionPaths: [setup.extension],
      },
    });
    const session = await pi.createAgentSessionFromServices({
      services, sessionManager: manager, model, thinkingLevel: expected.thinkingLevel, tools: [TOOL],
    });
    return { ...session, services, diagnostics: services.diagnostics };
  }, { cwd, agentDir: setup.agentDirectory, sessionManager: manager });
  const { session } = runtime;
  const active = session.getActiveToolNames();
  const available = session.getAllTools();
  const systemPromptBytes = Buffer.byteLength(session.systemPrompt, "utf8");
  if (session.sessionId !== sessionId || session.sessionFile || manager.getEntries().some(({ type }) => type === "message")) {
    throw new Error("browser_role_session_scope_invalid");
  }
  const toolSource = available[0]?.sourceInfo?.path;
  if (available.length !== 1 || available[0].name !== TOOL || typeof toolSource !== "string" ||
    path.relative(setup.extension, toolSource) !== "" || active.length !== 1 || active[0] !== TOOL) {
    throw new Error("browser_role_tool_scope_invalid");
  }
  if (session.model?.id !== expected.modelId || session.model?.provider !== expected.provider || session.thinkingLevel !== expected.thinkingLevel) {
    throw new Error("browser_role_model_changed");
  }
  if (!session.systemPrompt.includes(SYSTEM_PROMPT) || systemPromptBytes > 2048) throw new Error("browser_role_context_scope_invalid");
  process.send?.({ type: "browser_role_ready", sessionId, tools: active, systemPromptBytes, seededMessages: 0 });
  await pi.runRpcMode(runtime);
}

try {
  await main();
} catch (error) {
  const issue = /^browser_role_[a-z_]{1,55}$/.test(error?.message ?? "") ? error.message : "browser_role_boot_failed";
  process.send?.({ type: "browser_role_boot_error", issue });
  process.exitCode = 1;
  if (process.connected) process.disconnect();
}
