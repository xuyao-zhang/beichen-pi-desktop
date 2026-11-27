import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createSandboxRunner } from "../electron/sandbox/windows-sandbox.cjs";
import { createWorktreeService } from "../electron/workspace/worktree-service.cjs";

const exec = promisify(execFile);
const isWindows = process.platform === "win32" && process.arch === "x64";
const shell = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const build = fileURLToPath(new URL("../tools/build-windows-sandbox.ps1", import.meta.url));
const psArgs = (source) => ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(source, "utf16le").toString("base64")];

async function fixture(t) {
  const parent = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(parent, "beichen-hook-kernel-"));
  t.after(async () => {
    assert.equal(path.dirname(await fs.realpath(root)), parent);
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 80 });
  });
  const repo = path.join(root, "source");
  const workspaceState = path.join(root, "app", "workspace");
  const nativeState = path.join(workspaceState, "native-isolation");
  const helperPath = path.join(root, "beichen-windows-sandbox.exe");
  await fs.mkdir(repo);
  const git = (...args) => exec("git", ["-C", repo, ...args], { windowsHide: true,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "NUL", GIT_TERMINAL_PROMPT: "0" } });
  await git("init", "-b", "main");
  await fs.writeFile(path.join(repo, "keep.txt"), "Disposable fixture\n");
  await git("add", "--all");
  await git("-c", "user.email=fixture@example.invalid", "-c", "user.name=Kernel fixture", "-c", "commit.gpgsign=false", "commit", "-m", "fixture");
  const worktrees = createWorktreeService({ stateDir: workspaceState });
  const { workspaceId } = await worktrees.create({ cwd: repo, title: "Safe hook fixture" });
  await exec(shell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", build, "-OutputPath", helperPath], { windowsHide: true });
  const runner = createSandboxRunner({ stateDir: nativeState, helperPath,
    managedWorktrees: { root: path.join(workspaceState, "git-worktrees"), status: worktrees.status } });
  const run = (payload, script, signal) => runner.runManaged({ workspaceId, executable: shell, args: psArgs(script), signal,
    hookEvent: JSON.stringify(payload) }).result;
  return { root, run, owned: path.join(nativeState, "sandbox-workspaces") };
}

test("native hook scratch transports bounded UTF-8 privately, rejects extra fields and scrubs every completed capsule", {
  skip: !isWindows, timeout: 35_000,
}, async (t) => {
  const host = await fixture(t);
  const event = { schemaVersion: 1, event: "UserPromptSubmit", text: 'Disposable for isolation test 測試 "\nline two' };
  assert.throws(() => host.run({ ...event, authorization: "synthetic" }, "exit 0"), /event fields/i);
  assert.throws(() => host.run({ schemaVersion: 1, event: "PreToolUse", tool: "read", path: "../outside.txt" }, "exit 0"));
  const native = await host.run(event, [
    "$data = Get-Content -LiteralPath (Join-Path $env:BEICHEN_SANDBOX_TEMP 'hook-event.json') -Raw -Encoding UTF8 | ConvertFrom-Json",
    "@{ action = 'replaceText'; text = $data.text } | ConvertTo-Json -Compress | Set-Content -LiteralPath (Join-Path $env:BEICHEN_SANDBOX_TEMP 'hook-result.json') -Encoding UTF8",
  ].join("\n"));
  assert.equal(native.exitCode, 0, native.stderr);
  assert.equal(native.appContainer && native.jobAssigned && native.capabilityCount === 0, true);
  assert.deepEqual(JSON.parse(native.hookResult), { action: "replaceText", text: event.text });
  assert.equal(native.stdout, "");
  assert.deepEqual(await fs.readdir(host.owned), []);

  await assert.rejects(host.run(event,
    "('x' * 90000) | Set-Content -LiteralPath (Join-Path $env:BEICHEN_SANDBOX_TEMP 'hook-result.json') -Encoding UTF8"), /file bounds/i);
  assert.deepEqual(await fs.readdir(host.owned), []);

  const stop = new AbortController();
  const started = host.run(event, "Start-Sleep -Seconds 20", stop.signal);
  try {
    const until = Date.now() + 6_000;
    let uploaded = false;
    do {
      for (const capsule of await fs.readdir(host.owned)) {
        const file = await fs.stat(path.join(host.owned, capsule, "temporary", "hook-event.json")).catch(() => undefined);
        if (file?.isFile()) uploaded = true;
      }
      if (!uploaded) await delay(20);
    } while (!uploaded && Date.now() < until);
    assert.ok(uploaded, "The cancelled request really staged its event payload");
  } finally { stop.abort(); }
  const cancelled = await started;
  assert.equal(cancelled.cancelled, true);
  assert.equal(cancelled.hookResult, undefined);
  assert.deepEqual(await fs.readdir(host.owned), []);
});
