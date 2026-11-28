"use strict";

const { randomBytes } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { pathsEqual } = require("../runtime-utils.cjs");
const { withRulesDatabase } = require("../workbench-rules/rules-database.cjs");
const { cleanEnvironment, fault, startProcess } = require("./process.cjs");
const { temporaryScope } = require("./managed.cjs");
const { relativeDirectory } = require("./local.cjs");

const IMAGE = /^sha256:[a-f0-9]{64}$/;
const ID = /^[a-f0-9]{32}$/;
const PROFILE = /^[a-z\d][a-z\d_-]{0,63}$/i;
const LABEL = "com.beichen.environment.run";
const PROBE_AGE = 120_000;

function normalizedProfile(value) {
  if (!value || typeof value !== "object" || Object.keys(value).some((name) => !["imageId", "uid", "gid", "endpoint"].includes(name)) ||
    typeof value.imageId !== "string" || !IMAGE.test(value.imageId)) throw fault("environment_container_profile_invalid");
  const { imageId, uid = 1000, gid = 1000, endpoint = "default" } = value;
  if (![uid, gid].every((item) => Number.isSafeInteger(item) && item > 0 && item < 65_535) ||
    !["default", "desktop-linux"].includes(endpoint) || (process.platform !== "win32" && endpoint !== "default")) throw fault("environment_container_profile_invalid");
  return { imageId, uid, gid, endpoint };
}

function localEndpoint(name) {
  return process.platform === "win32" ? `npipe:////./pipe/${name === "desktop-linux" ? "dockerDesktopLinuxEngine" : "docker_engine"}` :
    "unix:///var/run/docker.sock";
}

function localName(runId) {
  if (!ID.test(runId ?? "")) throw fault("environment_container_run_invalid");
  return `beichen-env-${runId}`;
}

function safeBind(source, target) {
  if (!path.isAbsolute(source ?? "") || /[\u0000-\u001f\u007f,"]/u.test(source)) throw fault("environment_container_path_invalid");
  return `type=bind,source=${source},target=${target}`;
}

function dockerCreateArgs({ runId, profile, workspace, scratch, relativeCwd, script }) {
  const choice = normalizedProfile(profile);
  const relative = relativeDirectory(relativeCwd, "/");
  return ["container", "create", "--name", localName(runId), "--label", `${LABEL}=${runId}`, "--pull", "never", "--platform", "linux",
    "--read-only", "--network", "none", "--pids-limit", "256", "--cap-drop", "ALL", "--security-opt", "no-new-privileges=true",
    "--user", `${choice.uid}:${choice.gid}`, "--env", "HOME=/scratch", "--env", "TMPDIR=/scratch", "--env", "PATH=/usr/bin:/bin",
    "--mount", safeBind(workspace, "/work"), "--mount", safeBind(scratch, "/scratch"), "--workdir", relative ? `/work/${relative}` : "/work",
    "--entrypoint", "/bin/sh", choice.imageId, "-c", script];
}

function running(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code !== "ESRCH"; }
}

function receipts(stateDir, write, action) {
  return withRulesDatabase(stateDir, "container-runs.sqlite", write, (db) => {
    if (write) db.exec(`CREATE TABLE IF NOT EXISTS environment_containers (
      id TEXT PRIMARY KEY, endpoint TEXT NOT NULL, image TEXT NOT NULL, owner INTEGER NOT NULL
    )`);
    return action(db);
  });
}

function createContainerEnvironment({ host, managed, stateDir, getApprovedContainerProfile, authorizeContainer }) {
  const store = path.join(stateDir, "containers");
  const proofs = new Map();
  const active = new Set();
  const received = (result) => result.code === 0 && !result.reason;
  const inspectArgs = (name, format) => ["container", "inspect", "--format", format, name];

  async function authorized(input, scope, action) {
    const { profileId } = input;
    if (typeof profileId !== "string" || !PROFILE.test(profileId) || typeof getApprovedContainerProfile !== "function" ||
        typeof authorizeContainer !== "function" || await authorizeContainer({ profileId, scope, action }) !== true) {
      throw fault("environment_container_authorization_required");
    }
    return normalizedProfile(await getApprovedContainerProfile(profileId, scope));
  }

  function docker(executable, profile, config, args, opts) {
    return startProcess({ executable, args: ["--host", localEndpoint(profile.endpoint), "--config", config, ...args],
      env: cleanEnvironment({ HOME: config }), ...opts }).result;
  }

  async function inspectImage(executable, profile, config, signal) {
    const result = await docker(executable, profile, config, ["image", "inspect", "--format", "{{.Id}} {{.Os}}", profile.imageId], { signal });
    if (!received(result) || result.stdout.toString("utf8").trim() !== `${profile.imageId} linux`) throw fault("environment_container_image_unavailable");
  }

  async function cleanup(executable, profile, config, runId) {
    const name = localName(runId);
    const inspected = await docker(executable, profile, config, inspectArgs(name, '{{ index .Config.Labels "' + LABEL + '" }}'), {});
    if (received(inspected)) {
      if (inspected.stdout.toString("utf8").trim() !== runId) throw fault("environment_container_identity_changed");
      const removed = await docker(executable, profile, config, ["container", "rm", "--force", name], {});
      if (!received(removed) || removed.stdout.toString("utf8").trim() !== name) throw fault("environment_container_cleanup_pending");
    } else if (!/no such container|no such object/i.test(inspected.stderr.toString("utf8"))) {
      throw fault("environment_container_cleanup_pending");
    }
    receipts(store, true, (db) => db.prepare("DELETE FROM environment_containers WHERE id=? AND endpoint=? AND image=?")
      .run(runId, profile.endpoint, profile.imageId));
  }

  async function recover(executable, profile, config) {
    const pending = receipts(store, false, (db) => db.prepare("SELECT * FROM environment_containers WHERE endpoint=? AND image=? LIMIT 128")
      .all(profile.endpoint, profile.imageId)) ?? [];
    for (const item of pending) {
      if (ID.test(item.id) && (item.owner === process.pid ? !active.has(item.id) : !running(item.owner))) await cleanup(executable, profile, config, item.id);
    }
  }

  async function launch(executable, profile, config, { workspace, scratch, relativeCwd, script, signal, timeoutMs, beforeStart }) {
    const runId = randomBytes(16).toString("hex");
    const name = localName(runId);
    const args = dockerCreateArgs({ runId, profile, workspace, scratch, relativeCwd, script });
    signal?.throwIfAborted();
    receipts(store, true, (db) => db.prepare("INSERT INTO environment_containers VALUES (?,?,?,?)").run(runId, profile.endpoint, profile.imageId, process.pid));
    active.add(runId);
    try {
      const made = await docker(executable, profile, config, args, { signal, timeoutMs: 15_000 });
      if (!received(made) || !/^[a-f0-9]{64}$/.test(made.stdout.toString("utf8").trim())) throw fault("environment_container_create_failed");
      const receipt = await docker(executable, profile, config, inspectArgs(name, "{{json .}}"), { signal, limit: 128 * 1024 });
      let actual;
      try { actual = JSON.parse(receipt.stdout.toString("utf8")); } catch { throw fault("environment_container_receipt_invalid"); }
      if (!received(receipt) || !approvedContainer(actual, { runId, imageId: profile.imageId, workspace, scratch, uid: profile.uid, gid: profile.gid })) {
        throw fault("environment_container_receipt_invalid");
      }
      await beforeStart();
      const task = await docker(executable, profile, config, ["container", "start", "--attach", name], { signal, timeoutMs });
      let exitCode = null;
      if (!task.reason) {
        const final = await docker(executable, profile, config, inspectArgs(name, "{{.State.Running}} {{.State.ExitCode}}"), {});
        const match = /^false (\d+)$/m.exec(final.stdout.toString("utf8").trim());
        if (!received(final) || !match) throw fault("environment_container_receipt_invalid");
        exitCode = Number(match[1]);
      }
      return { exitCode, cancelled: Boolean(task.reason), reason: task.reason, stdout: task.stdout.toString("utf8"),
        stderr: task.stderr.toString("utf8"), verified: true, backend: "docker-isolated" };
    } finally {
      try { await cleanup(executable, profile, config, runId); }
      finally { active.delete(runId); }
    }
  }

  async function verify(input = {}) {
    const executable = await host.executable("docker");
    if (!executable) throw fault("environment_container_client_unavailable");
    const scope = await managed.resolve(input.scope);
    const profile = await authorized(input, scope, "probe");
    await temporaryScope(path.join(stateDir, "container-probes"), async (root) => {
      const workspace = path.join(root, "work");
      const scratch = path.join(root, "scratch");
      const config = path.join(root, "cli");
      await Promise.all([fs.mkdir(workspace, { mode: 0o755 }), fs.mkdir(scratch, { mode: 0o755 }), fs.mkdir(config, { mode: 0o700 })]);
      // On Unix the app-created probe mount is writable only by its owner's UID.
      if (process.getuid && (process.getuid() !== profile.uid || process.getgid() !== profile.gid)) throw fault("environment_container_identity_unavailable");
      await inspectImage(executable, profile, config, input.signal);
      await recover(executable, profile, config);
      const beforeStart = async () => {
        if (JSON.stringify(await authorized(input, scope, "probe")) !== JSON.stringify(profile)) throw fault("environment_container_authorization_required");
      };
      await beforeStart();
      const result = await launch(executable, profile, config, { workspace, scratch, relativeCwd: "", timeoutMs: 6_000, signal: input.signal,
        script: "printf owned > write.txt || exit 51\nprintf scratch > /scratch/test.txt || exit 52\n" +
          "(printf wrong > /beichen-read-only-root-check) 2>/dev/null && exit 53\nexit 0", beforeStart });
      if (result.exitCode !== 0 || result.cancelled || await fs.readFile(path.join(workspace, "write.txt"), "utf8").catch(() => "") !== "owned" ||
          await fs.readFile(path.join(scratch, "test.txt"), "utf8").catch(() => "") !== "scratch") throw fault("environment_container_native_probe_required");

      const abort = new AbortController();
      const signal = input.signal ? AbortSignal.any([input.signal, abort.signal]) : abort.signal;
      const pending = launch(executable, profile, config, { workspace, scratch, relativeCwd: "", timeoutMs: 12_000, signal,
        script: "printf ready > /scratch/ready.txt; sleep 4; printf leaked > /scratch/late.txt", beforeStart }).catch(() => undefined);
      const ends = Date.now() + 6_000;
      let ready = false;
      while (!ready && Date.now() < ends) {
        ready = await fs.stat(path.join(scratch, "ready.txt")).then(() => true, () => false);
        if (!ready) await delay(35);
      }
      abort.abort();
      const cancelled = await pending;
      await delay(4_050);
      if (!ready || cancelled?.reason !== "cancelled" || await fs.stat(path.join(scratch, "late.txt")).then(() => true, () => false)) {
        throw fault("environment_container_cancel_probe_failed");
      }
    });
    input.signal?.throwIfAborted();
    proofs.set(input.profileId, { profile, until: Date.now() + PROBE_AGE });
    return { state: "verified", verified: true, backend: "docker-isolated", networking: "isolated-namespace" };
  }

  async function run(input = {}) {
    const { script, signal, timeoutMs = 120_000 } = input;
    if (typeof script !== "string" || !script.trim() || script.includes("\0") || Buffer.byteLength(script, "utf8") > 12_000 ||
        !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 600_000) throw fault("environment_script_invalid");
    const executable = await host.executable("docker");
    if (!executable) throw fault("environment_container_client_unavailable");
    const proof = proofs.get(input.profileId);
    if (!proof || proof.until < Date.now()) throw fault("environment_container_native_probe_required");
    return managed.run(input.scope, async (scope, owned) => {
      const profile = await authorized(input, scope, "run");
      if (JSON.stringify(proof.profile) !== JSON.stringify(profile)) throw fault("environment_container_native_probe_required");
      const config = path.join(owned, "cli");
      const scratch = path.join(owned, "scratch");
      await Promise.all([fs.mkdir(config, { mode: 0o700 }), fs.mkdir(scratch, { mode: 0o700 })]);
      await inspectImage(executable, profile, config, signal);
      await recover(executable, profile, config);
      const beforeStart = async () => {
        if (JSON.stringify(await authorized(input, scope, "run")) !== JSON.stringify(profile)) throw fault("environment_container_authorization_required");
      };
      await beforeStart();
      return launch(executable, profile, config, { workspace: scope.root, scratch, relativeCwd: scope.relativeCwd, script, signal, timeoutMs, beforeStart });
    });
  }

  return { verify, run };
}

function approvedContainer(actual, expected) {
  const host = actual?.HostConfig;
  if (actual?.Name !== `/${localName(expected.runId)}` || actual.Config?.Labels?.[LABEL] !== expected.runId || actual.Image !== expected.imageId ||
    actual.Config?.User !== `${expected.uid}:${expected.gid}` || actual.State?.Running !== false || host?.ReadonlyRootfs !== true ||
    host?.NetworkMode !== "none" || host?.Privileged !== false || host?.PidMode === "host" || host?.IpcMode === "host" ||
    host?.RestartPolicy?.Name !== "no" || !host?.CapDrop?.includes("ALL") || host?.SecurityOpt?.length !== 1 ||
    !/^no-new-privileges(?:(?::|=)true)?$/.test(host.SecurityOpt[0]) ||
    !Array.isArray(actual.Mounts) || actual.Mounts.length !== 2) return false;
  const expectedMounts = [["/work", expected.workspace], ["/scratch", expected.scratch]];
  return expectedMounts.every(([destination, file]) => actual.Mounts.some((mount) => mount.Destination === destination &&
    mount.Type === "bind" && mount.RW === true && pathsEqual(mount.Source, file)));
}

module.exports = { createContainerEnvironment, approvedContainer, dockerCreateArgs, normalizeContainerProfile: normalizedProfile };
