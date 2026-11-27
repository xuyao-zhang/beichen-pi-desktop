"use strict";

const { capture, isCurrent, key } = require("../workbench-control-authority.cjs");
const { validSelection } = require("../orchestration/mission-transport.cjs");
const { pathsEqual } = require("../runtime-utils.cjs");
const { artifactId, inputObject, safeDiagnosticText } = require("./policy.cjs");

const TERMINAL = new Set(["finished", "failed", "cancelled"]);
const LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
const CHANGED = "browser-verification:changed";

function createBrowserVerificationApproval(dialog) {
  return async (window, { origin, startPath }, { locale, signal }) => {
    const chinese = locale === "zh";
    const choice = await dialog.showMessageBox(window, {
      type: "question", title: chinese ? "浏览器验证" : "Browser verification",
      message: chinese ? "允许验证此本机地址？" : "Allow verification of this local address?",
      detail: origin + startPath,
      buttons: chinese ? ["取消", "允许"] : ["Cancel", "Allow"], defaultId: 0, cancelId: 0, noLink: true, signal,
    });
    return choice.response === 1 && !signal.aborted;
  };
}

function modelChoices(input) {
  if (!Array.isArray(input)) return [];
  const offered = new Map();
  for (const model of input.slice(0, 200)) {
    if (!validSelection({ ...model, thinkingLevel: "off" })) continue;
    const thinkingLevels = LEVELS.filter((item) => Array.isArray(model.thinkingLevels) && model.thinkingLevels.includes(item));
    if (!thinkingLevels.length) continue;
    const { provider, modelId } = model;
    const option = { provider, modelId, label: safeDiagnosticText(model.label || modelId, 150) || modelId, thinkingLevels };
    offered.set(JSON.stringify([provider, modelId]), option);
  }
  return [...offered.values()];
}

function registerBrowserVerificationRoleIpc({ ipcMain, recordForEvent, scopeForRecord, scopeGenerationForRecord, modelsForScope,
  createVerifier, createRole, showApproval, canRun }) {
  if (![recordForEvent, scopeForRecord, scopeGenerationForRecord, modelsForScope, createVerifier, createRole,
    showApproval, canRun].every((method) => typeof method === "function")) {
    throw new Error("Browser verification needs trusted desktop bindings.");
  }
  const owners = new Map();
  const scopes = new Map();
  const running = new Set();
  let resources;
  let closing = false;
  let disposal;

  const bindingCurrent = (binding) => isCurrent(binding, scopeForRecord, scopeGenerationForRecord);
  const installed = (owner) => !closing && owners.get(owner.binding.record) === owner && !owner.abort.signal.aborted;
  const current = async (owner) => installed(owner) && await bindingCurrent(owner.binding) && installed(owner);

  function retire(owner) {
    owner.abort.abort();
    const { binding } = owner;
    if (owners.get(binding.record) === owner) owners.delete(binding.record);
    if (scopes.get(binding.key) === owner) scopes.delete(binding.key);
    binding.record.window.removeListener("closed", owner.close);
    return Promise.resolve().then(() => {
      if (owner.view && !TERMINAL.has(owner.view.phase)) return resources?.role.cancel(owner.view.id, binding.scope);
    }).catch(() => {});
  }

  function runtime() {
    if (resources) return resources;
    const verifier = createVerifier({
      assertScope: async (scope) => {
        const owner = scopes.get(key(scope));
        return owner ? current(owner) : false;
      },
      confirmOrigin: async (request) => {
        const owner = scopes.get(key(request.scope));
        if (!owner?.preparing || !await current(owner)) return false;
        try {
          const approved = await showApproval(owner.binding.record.window, request, {
            locale: owner.locale, signal: owner.abort.signal,
          });
          return approved === true && await current(owner);
        } catch { return false; }
      },
    });
    const role = createRole({ verifier, notify(scope, view) {
      const owner = scopes.get(key(scope));
      if (!owner || (!owner.preparing && owner.view?.id !== view.id)) return;
      if (owner.view?.id !== view.id && view.phase !== "preparing") return;
      owner.view = view;
      const notice = ++owner.notice;
      void current(owner).then((valid) => {
        if (valid && notice === owner.notice) owner.binding.record.window.webContents.send(CHANGED);
      }).catch(() => {});
    } });
    resources = { verifier, role };
    return resources;
  }

  async function authorize(event) {
    if (closing) throw new Error("browser_verification_scope_unavailable");
    const record = recordForEvent(event);
    const binding = await capture(record, scopeForRecord, scopeGenerationForRecord);
    const previous = owners.get(record);
    if (previous && (previous.binding.key !== binding.key || previous.binding.backend !== binding.backend ||
      previous.binding.generation !== binding.generation || !pathsEqual(previous.binding.cwd, binding.cwd))) await retire(previous);
    if (closing || !await bindingCurrent(binding)) throw new Error("browser_verification_scope_unavailable");
    return binding;
  }

  async function own(binding) {
    const existing = owners.get(binding.record);
    if (existing) {
      if (await current(existing)) return existing;
      await retire(existing);
    }
    const other = scopes.get(binding.key);
    if (other && await current(other)) throw new Error("browser_verification_scope_in_use");
    if (other) await retire(other);
    if (closing || !await bindingCurrent(binding)) throw new Error("browser_verification_scope_unavailable");
    // The native session can move between windows while authority is checked.
    if (scopes.has(binding.key) || owners.has(binding.record)) throw new Error("browser_verification_scope_in_use");
    const owner = { binding, abort: new AbortController(), notice: 0,
      close: () => { void retire(owner); } };
    owners.set(binding.record, owner);
    scopes.set(binding.key, owner);
    binding.record.window.once("closed", owner.close);
    return owner;
  }

  async function requireOwner(binding, id) {
    const owner = owners.get(binding.record);
    if (!owner || owner.view?.id !== artifactId(id) || !await current(owner)) {
      throw new Error("browser_verification_scope_unavailable");
    }
    return owner;
  }

  const routes = {
    async inspect(binding) {
      const allowed = canRun(binding.record);
      const models = allowed ? modelChoices(await modelsForScope(binding.scope)) : [];
      const owner = owners.get(binding.record);
      return { canRun: allowed, models, role: owner && await current(owner) ? owner.view ?? null : null };
    },
    async prepare(binding, input) {
      inputObject(input, ["url", "instructions", "selection", "viewport", "locale"]);
      if (!canRun(binding.record)) throw new Error("browser_verification_plan_mode");
      const owner = await own(binding);
      const offered = modelChoices(await modelsForScope(binding.scope));
      const selected = input.selection;
      const known = offered.find((model) => model.provider === selected?.provider && model.modelId === selected?.modelId &&
        model.thinkingLevels.includes(selected?.thinkingLevel));
      if (!known) throw new Error("browser_role_model_unavailable");
      if (!await current(owner) || !canRun(binding.record) || owner.preparing || (owner.view && !TERMINAL.has(owner.view.phase))) {
        throw new Error("browser_verification_busy");
      }
      owner.preparing = true;
      owner.locale = input.locale === "zh" ? "zh" : "en";
      try {
        const result = await runtime().role.prepare({ scope: binding.scope, url: input.url, selection: input.selection,
          instructions: input.instructions, viewport: input.viewport });
        if (!result.cancelled) owner.view = result;
        if (!await current(owner)) {
          if (!result.cancelled) await runtime().role.cancel(result.id, binding.scope).catch(() => {});
          throw new Error("browser_verification_scope_unavailable");
        }
        return result;
      } finally { owner.preparing = false; }
    },
    async start(binding, input) {
      inputObject(input, ["id"]);
      const owner = await requireOwner(binding, input.id);
      if (!canRun(binding.record)) throw new Error("browser_verification_plan_mode");
      const status = await runtime().role.start(input.id, owner.binding.scope);
      owner.view = status;
      return status;
    },
    async cancel(binding, input) {
      inputObject(input, ["id"]);
      const owner = await requireOwner(binding, input.id);
      const status = await runtime().role.cancel(input.id, owner.binding.scope);
      owner.view = status;
      return status;
    },
    async list(binding) {
      const owner = await own(binding);
      return runtime().verifier.listVerifications(owner.binding.scope);
    },
    async read(binding, input) {
      inputObject(input, ["id"]);
      const owner = await own(binding);
      return runtime().verifier.readVerification(owner.binding.scope, artifactId(input.id));
    },
    async screenshot(binding, input) {
      inputObject(input, ["id"]);
      const owner = await own(binding);
      const { screenshot, png } = await runtime().verifier.readScreenshot(owner.binding.scope, artifactId(input.id));
      return { ...screenshot, dataUrl: "data:image/png;base64," + png.toString("base64") };
    },
  };

  for (const [name, action] of Object.entries(routes)) {
    ipcMain.handle("browser-verification:" + name, async (event, input) => {
      const binding = await authorize(event);
      const pending = action(binding, input);
      running.add(pending);
      try {
        const result = await pending;
        if (closing || !await bindingCurrent(binding)) throw new Error("browser_verification_scope_unavailable");
        return result;
      } finally { running.delete(pending); }
    });
  }

  const dispose = () => disposal ??= (async () => {
    closing = true;
    for (const name of Object.keys(routes)) ipcMain.removeHandler("browser-verification:" + name);
    await Promise.allSettled([...owners.values()].map(retire));
    await resources?.role.dispose();
    await resources?.verifier.dispose();
    await Promise.allSettled(running);
  })();
  return { dispose, revoke(record) {
    const owner = owners.get(record);
    return owner ? retire(owner) : Promise.resolve();
  } };
}

module.exports = { registerBrowserVerificationRoleIpc, createBrowserVerificationApproval };
