"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { pathsEqual } = require("../runtime-utils.cjs");
const { bwrapArgs } = require("./local.cjs");
const { cleanEnvironment, startProcess, windowsOutput, fault } = require("./process.cjs");
const { temporaryScope } = require("./managed.cjs");

const BUBBLEWRAP = "/usr/bin/bwrap";
const WSLPATH = "/usr/bin/wslpath";
const LINUX_SYSTEM = ["/usr", "/bin", "/sbin", "/lib", "/lib64", "/etc/ld.so.cache"];
const PROBE_AGE = 120_000;
const NET = /^net:\[\d+\]$/;

// The guest supervisor owns the bwrap process. Closing the host stdin also
// closes the guest control stream, independently of a Windows process signal.
const SUPERVISOR = [
  "set -u", "exec 3<&0", "owner=$$",
  '"$@" </dev/null 3<&- &', "worker=$!",
  '( while IFS= read -r line <&3; do [ "$line" = cancel ] && break; done; kill -TERM "$owner" 2>/dev/null || : ) &',
  "watch=$!", 'trap \'kill -TERM "$worker" "$watch" 2>/dev/null || :; wait "$worker" 2>/dev/null || :; exit 143\' HUP INT TERM',
  'wait "$worker"; rc=$?', 'kill -TERM "$watch" 2>/dev/null || :', 'exit "$rc"',
].join("\n");

function guestArgs(distribution, command) {
  if (typeof distribution !== "string" || !distribution.trim() || distribution.length > 120 || distribution.startsWith("-") ||
    /[\u0000-\u001f\u007f]/u.test(distribution) || !Array.isArray(command) || !path.posix.isAbsolute(command[0] ?? "")) {
    throw fault("environment_wsl_distribution_invalid");
  }
  return ["--distribution", distribution, "--exec", ...command];
}

const quote = (text) => "'" + text.replaceAll("'", "'\\''") + "'";
const sameBwrap = (first, second) => first.code === 0 && second.code === 0 && !first.reason && !second.reason && first.stdout.equals(second.stdout);

function createWslEnvironment({ host, managed, stateDir, authorizeWsl }) {
  const proofs = new Map();
  async function selected(distribution) {
    const observed = await host.inspectWsl();
    const choice = observed.distributions?.find((item) => item.name === distribution && item.version === 2);
    if (!choice) throw fault("environment_wsl2_distribution_unavailable");
    const executable = await host.executable("wsl");
    if (!executable) throw fault("environment_wsl2_distribution_unavailable");
    return { executable, distribution: choice.name };
  }

  function processInGuest(selection, args, options = {}) {
    return startProcess({ executable: selection.executable, args: guestArgs(selection.distribution, args), env: cleanEnvironment(), ...options });
  }

  async function guestPath(selection, windowsPath, signal) {
    const translated = await processInGuest(selection, [WSLPATH, "-a", "-u", windowsPath], { signal }).result;
    const value = windowsOutput(translated.stdout).trim();
    if (translated.code !== 0 || !path.posix.isAbsolute(value) || value.length > 8_192 || /[\u0000-\u001f\u007f]/u.test(value)) {
      throw fault("environment_wsl_guest_path_unverified");
    }
    const reversed = await processInGuest(selection, [WSLPATH, "-a", "-w", value], { signal }).result;
    if (reversed.code !== 0 || !pathsEqual(windowsOutput(reversed.stdout).trim(), windowsPath)) throw fault("environment_wsl_guest_path_unverified");
    return value;
  }

  async function allow(input, kind, scoped) {
    if (typeof authorizeWsl !== "function" || await authorizeWsl({ action: kind, distribution: input.distribution, scope: scoped }) !== true) {
      throw fault("environment_wsl_authorization_required");
    }
  }

  async function runGuest(selection, { workspace, scratch, readonly, relativeCwd, script, timeoutMs, signal, beforeStart }) {
    const [root, temporary] = await Promise.all([guestPath(selection, workspace, signal), guestPath(selection, scratch, signal)]);
    const command = bwrapArgs({ workspace: root, scratch: temporary, readonly, relativeCwd, script });
    await beforeStart();
    return processInGuest(selection, ["/bin/sh", "-c", SUPERVISOR, "beichen-supervisor", BUBBLEWRAP, ...command],
      { signal, timeoutMs, gracefulPipe: true }).result;
  }

  async function verify(input = {}) {
    const selection = await selected(input.distribution);
    const scope = await managed.resolve(input.scope);
    await allow(input, "probe", scope);
    const version = await processInGuest(selection, [BUBBLEWRAP, "--version"], { signal: input.signal }).result;
    const baseline = await processInGuest(selection, ["/usr/bin/readlink", "/proc/self/ns/net"], { signal: input.signal }).result;
    const outsideNet = windowsOutput(baseline.stdout).trim();
    if (version.code !== 0 || baseline.code !== 0 || !NET.test(outsideNet)) throw fault("environment_wsl_native_probe_required");
    const readonly = (await Promise.all(LINUX_SYSTEM.map(async (entry) => {
      const result = await processInGuest(selection, ["/usr/bin/test", "-e", entry], { signal: input.signal }).result;
      return result.code === 0 ? entry : undefined;
    }))).filter(Boolean);
    await temporaryScope(path.join(stateDir, "wsl-probes"), async (root) => {
      const workspace = path.join(root, "work");
      const scratch = path.join(root, "scratch");
      const external = path.join(root, "external.txt");
      await Promise.all([fs.mkdir(workspace), fs.mkdir(scratch), fs.writeFile(external, "wsl-outside-canary")]);
      const hidden = await guestPath(selection, external, input.signal);
      const beforeStart = () => allow(input, "probe", scope);
      const result = await runGuest(selection, { workspace, scratch, readonly, relativeCwd: "", timeoutMs: 6_000, signal: input.signal, script:
        `printf owned > write.txt || exit 51\nprintf scratch > "$TMPDIR/test.txt" || exit 52\n` +
        `(: < ${quote(hidden)}) 2>/dev/null && exit 53\n(printf changed > ${quote(hidden)}) 2>/dev/null && exit 54\n` +
        "/usr/bin/readlink /proc/self/ns/net", beforeStart });
      const namespace = windowsOutput(result.stdout).trim();
      if (result.code !== 0 || result.reason || !NET.test(namespace) || namespace === outsideNet ||
          await fs.readFile(path.join(workspace, "write.txt"), "utf8").catch(() => "") !== "owned" ||
          await fs.readFile(path.join(scratch, "test.txt"), "utf8").catch(() => "") !== "scratch" ||
          await fs.readFile(external, "utf8") !== "wsl-outside-canary") throw fault("environment_wsl_native_probe_required");

      const cancel = new AbortController();
      const realSignal = input.signal ? AbortSignal.any([input.signal, cancel.signal]) : cancel.signal;
      const pending = runGuest(selection, { workspace, scratch, readonly, relativeCwd: "", timeoutMs: 6_000, signal: realSignal,
        script: 'printf ready > "$TMPDIR/ready.txt"; sleep 2; printf leaked > "$TMPDIR/late.txt"', beforeStart }).catch(() => undefined);
      const ready = path.join(scratch, "ready.txt");
      const end = Date.now() + 3_500;
      let observed = false;
      while (!observed && Date.now() < end) {
        observed = await fs.stat(ready).then(() => true, () => false);
        if (!observed) await delay(30);
      }
      cancel.abort();
      const cancelled = await pending;
      await delay(2_050);
      if (!observed || cancelled?.reason !== "cancelled" || await fs.stat(path.join(scratch, "late.txt")).then(() => true, () => false)) {
        throw fault("environment_wsl_cancel_probe_failed");
      }
    });
    input.signal?.throwIfAborted();
    proofs.set(selection.distribution, { readonly, version, until: Date.now() + PROBE_AGE });
    return { state: "verified", verified: true, backend: "wsl2-bwrap", distribution: selection.distribution, networking: "isolated-namespace" };
  }

  async function run(input = {}) {
    const { script, timeoutMs = 120_000, signal } = input;
    if (typeof script !== "string" || !script.trim() || script.includes("\0") || Buffer.byteLength(script, "utf8") > 12_000 ||
        !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 600_000) throw fault("environment_script_invalid");
    const selection = await selected(input.distribution);
    const proof = proofs.get(selection.distribution);
    if (!proof || proof.until < Date.now()) throw fault("environment_wsl_native_probe_required");
    return managed.run(input.scope, async (scope, scratch) => {
      await allow(input, "run", scope);
      const current = await processInGuest(selection, [BUBBLEWRAP, "--version"], { signal }).result;
      if (!sameBwrap(current, proof.version)) throw fault("environment_wsl_native_probe_required");
      const result = await runGuest(selection, { workspace: scope.root, scratch, relativeCwd: scope.relativeCwd,
        readonly: proof.readonly, script, timeoutMs, signal, beforeStart: () => allow(input, "run", scope) });
      return { exitCode: result.code, cancelled: Boolean(result.reason), reason: result.reason, backend: "wsl2-bwrap", verified: true,
        stdout: windowsOutput(result.stdout), stderr: windowsOutput(result.stderr) };
    });
  }

  return { verify, run };
}

module.exports = { createWslEnvironment, guestArgs };
