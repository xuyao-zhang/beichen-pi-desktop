"use strict";

const { createHash, randomBytes } = require("node:crypto");
const fs = require("node:fs/promises");
const net = require("node:net");
const path = require("node:path");
const { pathsEqual } = require("../runtime-utils.cjs");
const { temporaryScope } = require("./managed.cjs");
const { cleanEnvironment, fault, startProcess } = require("./process.cjs");

const ALIAS = "beichen-target";
const SUBSYSTEM = "beichen-workbench-v1";
const NAME = /^[a-zA-Z\d_][a-zA-Z\d_.-]{0,79}$/;
const DOMAIN = /^(?:[A-Za-z\d](?:[A-Za-z\d-]{0,61}[A-Za-z\d])?\.)*[A-Za-z\d](?:[A-Za-z\d-]{0,61}[A-Za-z\d])?\.?$/;
const ALGORITHMS = /^(?:ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521))$/;
const REMOTE_PROBE_AGE = 120_000;

function positivePort(value, allowSystem = false) {
  return Number.isSafeInteger(value) && value >= (allowSystem ? 1 : 1024) && value <= 65_535;
}

function keyText(key) {
  if (typeof key !== "string" || key.length > 12_000) throw fault("environment_ssh_host_key_invalid");
  const pieces = /^(\S+) ([A-Za-z\d+/]+={0,2})$/.exec(key);
  if (!pieces || !ALGORITHMS.test(pieces[1])) throw fault("environment_ssh_host_key_invalid");
  const decoded = Buffer.from(pieces[2], "base64");
  if (decoded.length < 9 || decoded.toString("base64").replace(/=+$/, "") !== pieces[2].replace(/=+$/, "")) throw fault("environment_ssh_host_key_invalid");
  const length = decoded.readUInt32BE(0);
  if (length >= decoded.length - 4 || decoded.subarray(4, 4 + length).toString("ascii") !== pieces[1]) throw fault("environment_ssh_host_key_invalid");
  return `${pieces[1]} ${decoded.toString("base64")}`;
}

function quotedPath(file) {
  if (typeof file !== "string" || file.length > 4096 || !path.isAbsolute(file) || /[\u0000-\u001f\u007f"%$]/u.test(file) ||
      (process.platform === "win32" && (!/^[a-z]:[\\/]/i.test(file) || /[<>:|?*]/u.test(file.slice(2))))) throw fault("environment_ssh_path_invalid");
  return `"${process.platform === "win32" ? file.replaceAll("\\", "/") : file.replaceAll("\\", "\\\\")}"`;
}

function profileValue(input) {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
    Object.keys(input).some((key) => !["host", "user", "port", "hostKey", "identityFile"].includes(key))) throw fault("environment_ssh_profile_invalid");
  const { host, user, port = 22 } = input;
  if (typeof host !== "string" || host.length > 253 || !host || (!net.isIP(host) && !DOMAIN.test(host)) ||
      typeof user !== "string" || !NAME.test(user) || !positivePort(port, true)) throw fault("environment_ssh_profile_invalid");
  const pinned = keyText(input.hostKey);
  quotedPath(input.identityFile);
  return { host, user, port, hostKey: pinned, identityFile: path.resolve(input.identityFile) };
}

async function confirmIdentityFile({ identityFile }) {
  const actual = await fs.realpath(identityFile).catch(() => undefined);
  const stat = await fs.lstat(identityFile).catch(() => undefined);
  if (!actual || !pathsEqual(actual, identityFile) || !stat?.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) throw fault("environment_ssh_identity_unavailable");
}

function localForward({ localPort, remotePort } = {}) {
  if (!positivePort(localPort) || !positivePort(remotePort, true)) throw fault("environment_ssh_forward_invalid");
  return `127.0.0.1:${localPort}:127.0.0.1:${remotePort}`;
}

async function makeConfig(root, profile, forwarding) {
  const config = path.join(root, "ssh_config");
  const known = path.join(root, "known_hosts");
  const content = [
    `Host ${ALIAS}`, `  HostName ${profile.host}`, `  User ${profile.user}`, `  Port ${profile.port}`,
    "  BatchMode yes", "  StrictHostKeyChecking yes", "  UpdateHostKeys no", `  HostKeyAlias ${ALIAS}`,
    `  UserKnownHostsFile ${quotedPath(known)}`, "  GlobalKnownHostsFile none", "  IdentitiesOnly yes",
    `  IdentityFile ${quotedPath(profile.identityFile)}`, "  IdentityAgent none", "  ForwardAgent no", "  ForwardX11 no",
    "  PermitLocalCommand no", "  ProxyCommand none", "  ProxyJump none", "  RequestTTY no", "  ConnectTimeout 8",
    "  ExitOnForwardFailure yes", "  ServerAliveInterval 15", "  ServerAliveCountMax 2",
    forwarding ? `  LocalForward ${forwarding.split(":").slice(0, 2).join(":")} ${forwarding.split(":").slice(2).join(":")}` : "  ClearAllForwardings yes", "",
  ].join("\n");
  await fs.writeFile(known, `${ALIAS} ${profile.hostKey}\n`, { mode: 0o600, flag: "wx" });
  await fs.writeFile(config, content, { mode: 0o600, flag: "wx" });
  return config;
}

function fingerprint(profile) {
  return createHash("sha256").update(JSON.stringify(profile)).digest("hex");
}

function createSshEnvironment({ host, stateDir, getApprovedProfile, resolveRemoteScope, authorize }) {
  const verified = new Map();
  const storage = path.join(stateDir, "ssh");
  async function cli() {
    const executable = await host.executable("ssh");
    if (!executable) throw fault("environment_ssh_unavailable");
    return executable;
  }

  async function verifyLocalConfig(input) {
    const profile = profileValue(input);
    const executable = await cli();
    return temporaryScope(storage, async (root) => {
      const file = await makeConfig(root, { ...profile, identityFile: path.join(root, "identity reference") });
      const result = await startProcess({ executable, args: ["-F", file, "-G", ALIAS], env: cleanEnvironment({ HOME: root }), limit: 64 * 1024 }).result;
      if (result.code !== 0 || result.reason) throw fault("environment_ssh_config_rejected");
      const shown = result.stdout.toString("utf8");
      const fields = new Map(shown.trim().split(/\r?\n/).map((line) => [line.slice(0, line.indexOf(" ")), line.slice(line.indexOf(" ") + 1)]));
      const enabled = (value) => ["yes", "true"].includes(fields.get(value));
      if (!enabled("batchmode") || !enabled("stricthostkeychecking") || !enabled("exitonforwardfailure") ||
        !enabled("clearallforwardings") || fields.get("hostkeyalias") !== ALIAS || fields.get("port") !== String(profile.port) ||
        fields.get("hostname")?.toLowerCase() !== profile.host.toLowerCase() || fields.get("user") !== profile.user) {
        throw fault("environment_ssh_config_rejected");
      }
      return { state: "configured", verified: false, localConfigVerified: true, liveConnection: false, strictHostKeyChecking: true, forwarding: "loopback-only" };
    });
  }

  async function allowed(profileId, action, input) {
    if (typeof profileId !== "string" || !NAME.test(profileId) || typeof getApprovedProfile !== "function" ||
      typeof resolveRemoteScope !== "function" || typeof authorize !== "function") throw fault("environment_ssh_authorization_required");
    const scope = await resolveRemoteScope(input);
    if (!scope || typeof scope.executionId !== "string" || !NAME.test(scope.executionId) ||
      await authorize({ profileId, action, scope }) !== true) throw fault("environment_ssh_authorization_required");
    const profile = profileValue(await getApprovedProfile(profileId, scope));
    const key = fingerprint(profile);
    return { profileId, scope, profile, key, async assertCurrent() {
      const current = await resolveRemoteScope(input);
      if (!current || current.executionId !== scope.executionId ||
        fingerprint(profileValue(await getApprovedProfile(profileId, current))) !== key ||
        await authorize({ profileId, action, scope: current }) !== true) throw fault("environment_ssh_authorization_required");
    } };
  }

  async function request(selected, action, input, signal, timeoutMs) {
    const executable = await cli();
    const nonce = randomBytes(24).toString("hex");
    return temporaryScope(storage, async (root) => {
      const config = await makeConfig(root, selected.profile);
      // A selected remote Workbench service is a fixed SSH subsystem. No caller text becomes a remote shell command.
      await confirmIdentityFile(selected.profile);
      await selected.assertCurrent();
      const result = await startProcess({ executable, args: ["-F", config, "-T", "-s", ALIAS, SUBSYSTEM],
        input: JSON.stringify({ protocol: 1, nonce, action, scope: selected.scope.executionId, input }) + "\n",
        env: cleanEnvironment({ HOME: root }), signal, timeoutMs, limit: 96 * 1024 }).result;
      if (result.code !== 0 || result.reason) throw fault("environment_ssh_transport_failed");
      let receipt;
      try { receipt = JSON.parse(result.stdout.toString("utf8")); } catch { throw fault("environment_ssh_receipt_invalid"); }
      if (receipt?.protocol !== 1 || receipt.nonce !== nonce || receipt.scope !== selected.scope.executionId || receipt.action !== action ||
        receipt.isolated !== true || receipt.hostNetworkDenied !== true) throw fault("environment_ssh_receipt_invalid");
      return receipt;
    });
  }

  async function verifyRemote({ profileId, scope, signal } = {}) {
    const selected = await allowed(profileId, "probe", scope);
    const receipt = await request(selected, "probe", undefined, signal, 15_000);
    if (receipt.workspaceWrite !== true || receipt.scratchWrite !== true || receipt.outsideReadDenied !== true ||
        receipt.outsideWriteDenied !== true || receipt.descendantCleanup !== true) throw fault("environment_ssh_receipt_invalid");
    verified.set(profileId, { key: selected.key, scope: selected.scope.executionId, until: Date.now() + REMOTE_PROBE_AGE });
    return { state: "verified", verified: true, ssh: true, networking: "host-network-denied" };
  }

  async function run({ profileId, scope, script, signal, timeoutMs = 60_000 } = {}) {
    if (typeof script !== "string" || !script.trim() || script.includes("\0") || Buffer.byteLength(script, "utf8") > 12_000 ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 600_000) throw fault("environment_script_invalid");
    const selected = await allowed(profileId, "run", scope);
    const proof = verified.get(profileId);
    if (!proof || proof.until < Date.now() || proof.key !== selected.key || proof.scope !== selected.scope.executionId) {
      throw fault("environment_ssh_probe_required");
    }
    const result = await request(selected, "run", script, signal, timeoutMs);
    if (!Number.isInteger(result.exitCode) || typeof result.stdout !== "string" || typeof result.stderr !== "string") throw fault("environment_ssh_receipt_invalid");
    return { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr, verified: true, backend: "ssh-guarded" };
  }

  async function forward({ profileId, scope, localPort, remotePort, signal, timeoutMs = 600_000 } = {}) {
    const binding = localForward({ localPort, remotePort });
    const selected = await allowed(profileId, "forward", scope);
    const executable = await cli();
    return temporaryScope(storage, async (root) => {
      const config = await makeConfig(root, selected.profile, binding);
      await confirmIdentityFile(selected.profile);
      await selected.assertCurrent();
      const result = await startProcess({ executable, args: ["-F", config, "-N", "-T", ALIAS],
        env: cleanEnvironment({ HOME: root }), signal, timeoutMs, limit: 16 * 1024 }).result;
      return { localAddress: "127.0.0.1", localPort, remoteAddress: "127.0.0.1", remotePort, exitCode: result.code, reason: result.reason };
    });
  }

  return { verifyLocalConfig, verifyRemote, run, forward };
}

module.exports = { createSshEnvironment, localForward, normalizeSshProfile: profileValue };
