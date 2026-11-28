"use strict";

// Settings → Safety → Sandbox tools: lists the developer tools found on the
// host Path, and lets the user allow one folder at a time inside the sandbox.
// Allowing a folder that AppContainers cannot already read grants read and
// execute to Beichen's toolchain capability SID (see sandbox-environment.cjs);
// a folder only an administrator can change returns the exact command to run
// in an elevated terminal instead. Every step is re-checked by a real
// sandboxed read probe.

const { discoverToolchains, toolchainRefusal, sandboxVariables } = require("./sandbox-environment.cjs");
const { pathKey } = require("../workspace/workspace-paths.cjs");

function issue(code, extra = {}) { return Object.assign(new Error(code), { code, ...extra }); }

function elevatedCommand(directory, sid) {
  return `icacls "${directory}" /grant "*${sid}:(OI)(CI)(RX)"`;
}

function createToolchainAccess({ runner, store, hostEnv = process.env }) {
  if (!runner || !store) throw issue("sandbox_environment_unavailable");
  let capability;
  const sid = async () => (capability ??= (await runner.toolchainCapability()).capabilitySid);

  async function status() {
    const settings = store.read();
    const discovered = await discoverToolchains(hostEnv);
    const rows = new Map();
    for (const item of discovered) rows.set(pathKey(item.directory), { ...item, found: true });
    for (const item of settings.toolchains) {
      const existing = rows.get(pathKey(item.directory));
      rows.set(pathKey(item.directory), { ...(existing ?? { found: false }), directory: item.directory,
        tools: existing?.tools ?? item.tools, allowed: true, access: item.access });
    }
    const list = [...rows.values()];
    const capabilitySid = await sid().catch(() => undefined);
    let probes = [];
    if (list.length) {
      const directories = list.map((item) => item.directory);
      const plain = await runner.probeRead(directories, { toolchainRead: false }).catch(() => []);
      const withCapability = capabilitySid ? await runner.probeRead(directories, { toolchainRead: true }).catch(() => []) : [];
      probes = list.map((_, index) => ({ plain: plain[index]?.readable === true, capability: withCapability[index]?.readable === true }));
    }
    const toolchains = list.map((item, index) => {
      const probe = probes[index] ?? { plain: false, capability: false };
      const readable = probe.plain || probe.capability;
      const state = item.allowed ? (readable ? "allowed" : "unreadable") : readable ? "available" : "needs-access";
      return { directory: item.directory, tools: item.tools, found: item.found, state, defaultAccess: probe.plain,
        ...(item.access ? { access: item.access } : {}) };
    });
    const { variables, stripped, inherit } = sandboxVariables(hostEnv, settings.inherit);
    return {
      inherit, variables: Object.keys(variables), stripped: stripped.map(({ name, reason }) => ({ name, reason })),
      toolchains, ...(capabilitySid ? { capabilitySid } : {}), ...(settings.unreadable ? { unreadable: true } : {}),
    };
  }

  async function knownDirectory(directory) {
    if (typeof directory !== "string" || toolchainRefusal(directory, hostEnv)) throw issue("sandbox_toolchain_invalid");
    const discovered = await discoverToolchains(hostEnv);
    const match = discovered.find((item) => pathKey(item.directory) === pathKey(directory)) ??
      store.read().toolchains.find((item) => pathKey(item.directory) === pathKey(directory));
    if (!match) throw issue("sandbox_toolchain_unknown");
    return match;
  }

  // The user agreed to make this folder available inside the sandbox.
  async function allow(directory) {
    const match = await knownDirectory(directory);
    const [plain] = await runner.probeRead([match.directory], { toolchainRead: false });
    if (plain?.readable) {
      store.allow({ directory: match.directory, tools: match.tools, access: "default" });
      return { directory: match.directory, access: "default" };
    }
    const granted = await runner.setToolchainRead(match.directory, true);
    if (granted.error) {
      const capabilitySid = granted.capabilitySid ?? await sid();
      if (granted.error === "access-denied") {
        throw issue("sandbox_toolchain_needs_administrator", { command: elevatedCommand(match.directory, capabilitySid) });
      }
      throw issue("sandbox_toolchain_refused");
    }
    const [verified] = await runner.probeRead([match.directory], { toolchainRead: true });
    if (!verified?.readable) {
      await runner.setToolchainRead(match.directory, false).catch(() => {});
      throw issue("sandbox_toolchain_unreadable");
    }
    store.allow({ directory: match.directory, tools: match.tools, access: "granted" });
    return { directory: match.directory, access: "granted" };
  }

  // After an administrator ran the elevated command: record the folder once the sandbox can read it.
  async function recheck(directory) {
    const match = await knownDirectory(directory);
    const [verified] = await runner.probeRead([match.directory], { toolchainRead: true });
    if (!verified?.readable) throw issue("sandbox_toolchain_unreadable");
    const [plain] = await runner.probeRead([match.directory], { toolchainRead: false });
    store.allow({ directory: match.directory, tools: match.tools, access: plain?.readable ? "default" : "granted" });
    return { directory: match.directory, access: plain?.readable ? "default" : "granted" };
  }

  async function revoke(directory) {
    const record = store.read().toolchains.find((item) => pathKey(item.directory) === pathKey(directory));
    if (!record) throw issue("sandbox_toolchain_unknown");
    let removal;
    if (record.access === "granted") {
      const result = await runner.setToolchainRead(record.directory, false).catch((error) => ({ error: "failed", message: error.message }));
      if (result.error) removal = { command: `icacls "${record.directory}" /remove "*${result.capabilitySid ?? await sid()}"` };
    }
    store.remove(record.directory);
    return { directory: record.directory, removed: true, ...(removal ? { removal } : {}) };
  }

  function setInherit(inherit) {
    store.setInherit(inherit);
  }

  return Object.freeze({ status, allow, recheck, revoke, setInherit });
}

module.exports = { createToolchainAccess };
