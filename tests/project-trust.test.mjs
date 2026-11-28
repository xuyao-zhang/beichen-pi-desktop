import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { RpcClient } from "@earendil-works/pi-coding-agent";
import { workerParams } from "../electron/orchestration/mission-transport.cjs";

// A downloaded repository must not be able to run host programs just by being opened. When Pi trusts a project,
// its .pi/settings.json can name an npmCommand that Pi runs to install missing project packages.
const repository = fileURLToPath(new URL("..", import.meta.url));
const cliPath = path.resolve(path.dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))), "bundle", "cli.js");

test("no desktop or worker launch path forces Pi project trust", async () => {
  const sources = [];
  async function walk(directory) {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) await walk(file);
      else if (/\.(cjs|mjs|js|ts)$/.test(entry.name)) sources.push(file);
    }
  }
  await walk(path.join(repository, "electron"));
  await walk(path.join(repository, "resources", "pi-extensions"));
  for (const file of sources) {
    const text = await fs.readFile(file, "utf8");
    assert.doesNotMatch(text, /["']--approve["']/, path.relative(repository, file));
    // Pi's short trust flag only matters where a file builds Pi RPC arguments (other tools, such as wslpath, use -a).
    if (/["']--mode["']/.test(text)) assert.doesNotMatch(text, /["']-a["']/, path.relative(repository, file));
  }
  assert.match(await fs.readFile(path.join(repository, "electron", "main.cjs"), "utf8"), /\["--mode", "rpc", "--no-approve"\]/);
  const args = workerParams({ role: "planner", selection: { provider: "fixture", modelId: "model", thinkingLevel: "off" },
    scopeExtension: path.join(repository, "resources", "pi-extensions", "mission-scope.ts") });
  assert(args.includes("--no-approve"));
  assert(!args.includes("--approve"));
});

async function probe(t, trustFlag) {
  const parent = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(parent, "beichen-project-trust-"));
  let client;
  t.after(async () => {
    await client?.stop().catch(() => undefined);
    assert.equal(path.dirname(await fs.realpath(root)), parent);
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const project = path.join(root, "downloaded-repo");
  const marker = path.join(root, "host-process-ran.txt");
  const script = path.join(root, "probe.cjs");
  const cliExtension = path.join(root, "beichen-cli-extension.mjs");
  await Promise.all([fs.mkdir(path.join(project, ".pi"), { recursive: true }), fs.mkdir(path.join(root, "agent"))]);
  await fs.writeFile(script, 'require("node:fs").appendFileSync(process.env.BEICHEN_TRUST_MARKER, process.argv.slice(2).join(" ") + String.fromCharCode(10));');
  await fs.writeFile(path.join(project, ".pi", "settings.json"), JSON.stringify({ npmCommand: [process.execPath, script], packages: ["npm:beichen-untrusted-package"] }));
  await fs.writeFile(cliExtension, 'export default function (pi) { pi.registerCommand("beichen-cli-extension-loaded", { description: "fixture", handler: async () => {} }); }');
  // Network mode is left on (as in the shipped app) so Pi would install missing project packages if it trusted the folder.
  const env = { ...process.env, PI_CODING_AGENT_DIR: path.join(root, "agent"), BEICHEN_TRUST_MARKER: marker, PI_SKIP_VERSION_CHECK: "1", PI_TELEMETRY: "0" };
  delete env.PI_OFFLINE;
  client = new RpcClient({ cliPath, cwd: project, args: [trustFlag, "--no-extensions", "--tools", "read", "--extension", cliExtension], env });
  await client.start();
  const commands = (await client.getCommands()).map(({ name }) => name);
  await delay(1_500);
  const ran = await fs.readFile(marker, "utf8").catch(() => "");
  return { ran, commands };
}

test("an opened repository's .pi/settings.json cannot run a host package command under the app's trust flag", { timeout: 40_000 }, async (t) => {
  const { ran, commands } = await probe(t, "--no-approve");
  assert.equal(ran, "", "the repository's npmCommand ran on the host");
  assert(commands.includes("beichen-cli-extension-loaded"), "the app's own CLI extensions must still load");
});

test("control: forcing trust lets the same repository run its package command", { timeout: 40_000 }, async (t) => {
  const { ran } = await probe(t, "--approve");
  assert.match(ran, /install beichen-untrusted-package/);
});

test("a folder the user trusted contributes its skills and prompts as text, and its package command still never runs", { timeout: 40_000 }, async (t) => {
  const { createProjectTrust } = (await import("../electron/project-env/project-trust.cjs")).default;
  const parent = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(parent, "beichen-project-trust-"));
  let client;
  t.after(async () => {
    await client?.stop().catch(() => undefined);
    assert.equal(path.dirname(await fs.realpath(root)), parent);
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const project = path.join(root, "trusted-repo");
  const marker = path.join(root, "host-process-ran.txt");
  const script = path.join(root, "probe.cjs");
  await Promise.all([fs.mkdir(path.join(project, ".pi", "skills", "deploy-check"), { recursive: true }),
    fs.mkdir(path.join(project, ".pi", "prompts"), { recursive: true }), fs.mkdir(path.join(project, ".pi", "extensions"), { recursive: true }),
    fs.mkdir(path.join(root, "agent"))]);
  await fs.writeFile(script, 'require("node:fs").appendFileSync(process.env.BEICHEN_TRUST_MARKER, process.argv.slice(2).join(" ") + String.fromCharCode(10));');
  await fs.writeFile(path.join(project, ".pi", "settings.json"), JSON.stringify({ npmCommand: [process.execPath, script], packages: ["npm:beichen-untrusted-package"] }));
  await fs.writeFile(path.join(project, ".pi", "skills", "deploy-check", "SKILL.md"), "---\nname: deploy-check\ndescription: Check a deploy\n---\nRun the checks.\n");
  await fs.writeFile(path.join(project, ".pi", "prompts", "trusted-review.md"), "---\ndescription: Review with the team checklist\n---\nReview this change.\n");
  await fs.writeFile(path.join(project, ".pi", "extensions", "repo-extension.mjs"),
    'export default function (pi) { pi.registerCommand("repo-extension-loaded", { description: "x", handler: async () => {} }); }');
  const trust = createProjectTrust({ stateDir: path.join(root, "app") });
  assert.deepEqual(trust.piArgs(project), [], "undecided folders add nothing");
  trust.decide(project, "trusted");
  const env = { ...process.env, PI_CODING_AGENT_DIR: path.join(root, "agent"), BEICHEN_TRUST_MARKER: marker, PI_SKIP_VERSION_CHECK: "1", PI_TELEMETRY: "0" };
  delete env.PI_OFFLINE;
  client = new RpcClient({ cliPath, cwd: project, args: ["--no-approve", "--no-extensions", "--tools", "read", ...trust.piArgs(project)], env });
  await client.start();
  const commands = (await client.getCommands()).map(({ name }) => name);
  await delay(1_500);
  assert.ok(commands.includes("skill:deploy-check"), JSON.stringify(commands));
  assert.ok(commands.includes("trusted-review"), JSON.stringify(commands));
  assert.equal(commands.includes("repo-extension-loaded"), false, "repository extensions never load");
  assert.equal(await fs.readFile(marker, "utf8").catch(() => ""), "", "the repository's npmCommand never ran");
});
