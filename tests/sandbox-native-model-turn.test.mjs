import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { nativeToolsFixture, POWERSHELL_TOOL, tree, windowsOnly } from "./fixtures/native-tools-rpc.mjs";

// A real Pi RPC Agent turn against a scripted loopback model: the model asks for the isolated PowerShell,
// Pi's own loop runs the tool_call policy and the AppContainer sandbox, and the next model request carries
// exactly what the native programs wrote and the exit code they returned. Nothing leaves 127.0.0.1.
const require = createRequire(import.meta.url);
const { createScriptedOpenAI, trailingToolResults, textOf } = require("./fixtures/scripted-openai.cjs");
const { createPowerShellHost } = require("../electron/workbench/powershell-host.cjs");

function hostGitDirectory() {
  for (const directory of (process.env.Path ?? process.env.PATH ?? "").split(";")) {
    if (!directory) continue;
    const candidate = path.join(directory, "git.exe");
    try { require("node:fs").accessSync(candidate); return directory; } catch {}
  }
  return undefined;
}

test("native programs run by the model in the isolated PowerShell return their own output and exit codes to the model", {
  skip: !windowsOnly, timeout: 180_000,
}, async (t) => {
  const gitDirectory = hostGitDirectory();
  const commands = [
    // A failing native program: its stdout, its stderr and its own exit code.
    "cmd.exe /d /c \"echo native-out & echo native-err 1>&2 & exit 7\"",
    // A user-allowed toolchain by name (git), a native program reading the Worktree, and a later success.
    ...(gitDirectory ? ["git --version; findstr.exe /n marker notes.md; \"git=$LASTEXITCODE\""] : []),
    // A native program cannot write outside the Worktree.
    "",
  ];
  const model = createScriptedOpenAI({
    plan: (request, { trailingToolResults: results }) => {
      const done = (request.body?.messages ?? []).filter((message) => message?.role === "tool").length;
      if (done < commands.length) {
        return { steps: [{ tool: { id: `call-${done + 1}`, name: POWERSHELL_TOOL, arguments: { command: commands[done] } } }] };
      }
      return { steps: [{ text: `saw ${results(request.body).length} result` }] };
    },
  });
  await model.start();
  t.after(() => model.close());
  const f = await nativeToolsFixture(t, { files: { "notes.md": "marker line\n" }, modelBaseUrl: model.baseUrl });
  commands[commands.length - 1] = `cmd.exe /d /c "echo x>${path.join(f.outside, "native-escape.txt")}"`;
  if (gitDirectory) {
    // The user allows the toolchain folder in Settings → Safety; Program Files is readable without an ACL change.
    const toolchains = createPowerShellHost({ stateDir: f.stateDir, sessionDatabase: f.database, helperPath: f.helperPath }).sandboxToolchains();
    const allowed = await toolchains.allow(gitDirectory);
    assert.equal(allowed.access, "default", "the test must not change ACLs outside its temp folder");
  }
  const outsideBefore = await tree(f.outside);
  const client = await f.start("bypass");
  await client.prompt("Run the native checks.", { timeout: 150_000 });

  const toolMessages = model.requests.flatMap((request) => trailingToolResults(request.body));
  assert.equal(model.requests.length, commands.length + 1, "one model request per tool result, then the final answer");
  const results = model.requests.slice(1).map((request) => textOf(trailingToolResults(request.body)[0]?.content));
  assert.equal(results.length, commands.length);
  assert.ok(toolMessages.length >= commands.length);

  const [failing, ...rest] = results;
  assert.match(failing, /受控 PowerShell 退出码 7/);
  assert.match(failing, /^native-out\s*$/m);
  assert.match(failing, /^native-err\s*$/m);
  if (gitDirectory) {
    const [gitResult] = rest;
    assert.match(gitResult, /受控 PowerShell 退出码 0/);
    assert.match(gitResult, /^git version \d+\.\d+/m);
    assert.match(gitResult, /^1:marker line\s*$/m);
    assert.match(gitResult, /^git=0\s*$/m);
  }
  const escape = rest.at(-1);
  assert.doesNotMatch(escape, /退出码 0\b/);
  assert.match(escape, /Access is denied|拒绝访问/);
  assert.deepEqual(await tree(f.outside), outsideBefore);
  await assert.rejects(fs.stat(path.join(f.outside, "native-escape.txt")), { code: "ENOENT" });

  // Pi recorded the same results in the session: the kernel boundary held for every call.
  const ends = client.events.filter((event) => event.type === "tool_execution_end" && event.toolName === POWERSHELL_TOOL);
  assert.equal(ends.length, commands.length);
  assert.deepEqual(ends.map((event) => event.result?.details?.exitCode),
    [7, ...(gitDirectory ? [0] : []), ends.at(-1).result.details.exitCode]);
  for (const event of ends) assert.equal(event.result.details.kernelIsolation, true);
  assert.notEqual(ends.at(-1).result.details.exitCode, 0);
});
