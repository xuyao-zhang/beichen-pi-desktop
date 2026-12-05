import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { nativeToolsFixture, POWERSHELL_TOOL, TOOLS, windowsOnly } from "./fixtures/native-tools-rpc.mjs";

// The desktop changes the permission mode of a running Pi through its mode channel. A real Pi RPC process
// applies the change to the next tool call, re-decides an approval card that is open, changes the tools it
// offers before the next model request, and runs the Plan loop (beichen_submit_plan) inside one turn.
const require = createRequire(import.meta.url);
const permissions = require("../electron/workbench/permissions.cjs");
const { createModeChannels } = require("../electron/workbench/permission-mode-channel.cjs");
const { createScriptedOpenAI, trailingToolResults, textOf } = require("./fixtures/scripted-openai.cjs");
const { ArtifactStore } = require("../electron/artifacts/store.cjs");

const PLAN_TOOL = permissions.SUBMIT_PLAN_TOOL;
const text = (reply) => reply.result?.content?.map((part) => part.text).join("\n") ?? reply.decision?.reason ?? reply.error ?? "";

async function channelFor(f, mode) {
  const channels = createModeChannels(path.join(f.scratch, "app-data", "permission-modes"));
  const channel = channels.open(mode);
  return channel;
}

function statusEvents(client) {
  return client.ui.filter((event) => event.method === "setStatus" && event.statusKey === "beichen.approval");
}

test("a mode change applies to the next tool call of the same Pi process and re-decides an open approval card", {
  skip: !windowsOnly, timeout: 120_000,
}, async (t) => {
  const f = await nativeToolsFixture(t, { files: { "notes.md": "notes\n" } });
  const channel = await channelFor(f, "manual");
  const client = await f.start("bypass", { env: { BEICHEN_WORKBENCH_PERMISSION_CHANNEL: channel.file } });
  const pid = client.pid;

  // The launch variable says Bypass, but the channel decides: Manual asks.
  const asked = await client.tool("write", { path: "manual.txt", content: "manual\n" }, { answer: false });
  assert.match(asked.decision.reason, /not approved/);
  await assert.rejects(fs.stat(f.file("manual.txt")), { code: "ENOENT" });

  channel.write({ mode: "accept-edits" });
  const applied = await client.tool("write", { path: "accept.txt", content: "accept\n" });
  assert.ok(applied.result, text(applied));
  assert.equal(await fs.readFile(f.file("accept.txt"), "utf8"), "accept\n");

  // Plan is bound to its session: in this session it blocks, for another session it reads as Manual.
  channel.write({ mode: "plan", sessionId: f.session.id });
  const planned = await client.tool("write", { path: "plan.txt", content: "plan\n" });
  assert.equal(planned.decision.reason, permissions.PLAN_BLOCK);
  channel.write({ mode: "plan", sessionId: "another-session" });
  const otherSession = await client.tool("write", { path: "other.txt", content: "other\n" }, { answer: false });
  assert.ok(otherSession.prompt, "a Plan entry for another session must read as Manual");

  // A torn or foreign channel file fails closed to Manual.
  await fs.writeFile(channel.file, "{not json");
  const torn = await client.tool("write", { path: "torn.txt", content: "torn\n" }, { answer: false });
  assert.ok(torn.prompt);

  // An open card: switching to Accept Edits lets the write run without the click; the card is announced as settled.
  channel.write({ mode: "manual" });
  const released = await client.tool("write", { path: "released.txt", content: "released\n" }, {
    answer: false,
    async beforeAnswer(prompt) {
      const nonce = /审批 · Approval: ([a-f0-9]{24})/.exec(prompt.message)?.[1];
      assert.ok(nonce, "the card names itself");
      // The approval line sits before the diff, so the card's diff stays verbatim.
      assert.ok(prompt.message.indexOf("审批 · Approval:") < prompt.message.indexOf("差异 · Diff:"));
      channel.write({ mode: "accept-edits" });
      await client.waitFor(() => statusEvents(client).some((event) => event.statusText === `settled ${nonce} allow accept-edits`), "settled card");
    },
  });
  // The late "deny" click reached a dialog Pi had already closed and changed nothing.
  assert.ok(released.result, text(released));
  assert.equal(await fs.readFile(f.file("released.txt"), "utf8"), "released\n");

  // Switching an open card to Plan refuses it with Plan's reason.
  channel.write({ mode: "manual" });
  const refused = await client.tool("write", { path: "refused.txt", content: "refused\n" }, {
    answer: true,
    async beforeAnswer(prompt) {
      const nonce = /审批 · Approval: ([a-f0-9]{24})/.exec(prompt.message)[1];
      channel.write({ mode: "plan", sessionId: f.session.id });
      await client.waitFor(() => statusEvents(client).some((event) => event.statusText === `settled ${nonce} deny plan`), "settled card");
    },
  });
  assert.equal(refused.decision.reason, permissions.PLAN_BLOCK);
  await assert.rejects(fs.stat(f.file("refused.txt")), { code: "ENOENT" });

  // A denial with a note: the desktop stores the note for this card, then answers it; the model receives the note.
  channel.write({ mode: "manual" });
  const noted = await client.tool("write", { path: "noted.txt", content: "noted\n" }, {
    answer: false,
    async beforeAnswer(prompt) {
      const nonce = /审批 · Approval: ([a-f0-9]{24})/.exec(prompt.message)[1];
      assert.equal(channel.comment(nonce, "  Put it in docs/notes.md instead.  "), true);
    },
  });
  assert.match(noted.decision.reason, /not approved\.[\s\S]*The person declined it and said:\nPut it in docs\/notes\.md instead\./);
  await assert.rejects(fs.stat(f.file("noted.txt")), { code: "ENOENT" });
  assert.deepEqual((await fs.readdir(path.dirname(channel.file))).filter((name) => name.includes(".comment-")), [], "the note is read once");
  // A plain denial carries no note.
  const plain = await client.tool("write", { path: "plain.txt", content: "plain\n" }, { answer: false });
  assert.equal(plain.decision.reason, "操作未获得本次授权。 · This operation was not approved.");

  // A mode that still asks keeps the card open for the person: Auto still asks for this command.
  channel.write({ mode: "manual" });
  const command = "Set-Content -LiteralPath kept.txt -Value kept";
  const kept = await client.tool(POWERSHELL_TOOL, { command }, {
    answer: true,
    async beforeAnswer(prompt) {
      const settledBefore = statusEvents(client).length;
      channel.write({ mode: "auto" });
      await new Promise((resolve) => setTimeout(resolve, 400));
      assert.equal(statusEvents(client).length, settledBefore, "Auto still asks, so the card stays open");
      assert.match(prompt.message, /允许这一次操作/);
    },
  });
  assert.equal(kept.result.details.exitCode, 0, text(kept));
  assert.equal(client.pid, pid);
});

test("Plan in one turn: the model submits a plan, the person asks for more, then approves into Accept Edits and the same turn edits", {
  skip: !windowsOnly, timeout: 180_000,
}, async (t) => {
  const seen = [];
  const model = createScriptedOpenAI({
    plan: (request) => {
      const tools = (request.body?.tools ?? []).map((tool) => tool.function?.name);
      const results = trailingToolResults(request.body).map((message) => textOf(message.content));
      seen.push({ tools, results, system: request.body?.messages?.[0]?.content });
      const call = (id, name, args) => ({ steps: [{ tool: { id, name, arguments: args } }] });
      switch (seen.length) {
        case 1: return call("try-write", "write", { path: "early.txt", content: "too early\n" });
        case 2: return call("plan-1", PLAN_TOOL, { title: "Notes", plan: "# Notes\n\nAdd a notes file.\n\n## Write the file\nCreate planned.txt." });
        case 3: return call("plan-2", PLAN_TOOL, { plan: "# Notes v2\n\n## Write the file\nCreate planned.txt.\n\n## Verify\nRead it back." });
        case 4: return call("implement", "write", { path: "planned.txt", content: "planned\n" });
        default: return { steps: [{ text: "Implemented the approved plan." }] };
      }
    },
  });
  await model.start();
  t.after(() => model.close());
  const f = await nativeToolsFixture(t, { files: { "notes.md": "notes\n" }, modelBaseUrl: model.baseUrl });
  const channel = await channelFor(f, "plan");
  channel.write({ mode: "plan", sessionId: f.session.id });
  const artifactDatabase = path.join(f.scratch, "app-data", "artifacts.sqlite");
  const client = await f.start("manual", { tools: [...TOOLS, PLAN_TOOL], env: {
    BEICHEN_WORKBENCH_PERMISSION_CHANNEL: channel.file, BEICHEN_ARTIFACT_DATABASE: artifactDatabase, BEICHEN_ARTIFACT_ACCESS: "publish" } });
  const pid = client.pid;

  // Plays the desktop: answer each plan card once it opens.
  const cards = [];
  const answers = [
    () => ({ decision: "keep-planning", feedback: "Also verify the file." }),
    () => { channel.write({ mode: "accept-edits" }); return { decision: "accept-edits" }; },
  ];
  const watcher = setInterval(() => {
    for (const event of client.ui) {
      if (event.method !== "editor" || cards.some((card) => card.id === event.id)) continue;
      cards.push(event);
      const value = answers[cards.length - 1]?.();
      client.send({ type: "extension_ui_response", id: event.id, value: JSON.stringify(value) });
    }
  }, 20);
  t.after(() => clearInterval(watcher));
  await client.prompt("Plan, then implement the notes file.", { timeout: 150_000 });
  clearInterval(watcher);

  // Plan offered read tools, verified read-only PowerShell and the plan tool, never edits; the early write was refused with Plan's reason.
  for (const request of seen.slice(0, 3)) {
    assert.ok(request.tools.includes(PLAN_TOOL), JSON.stringify(request.tools));
    for (const name of ["write", "edit", "apply_patch"]) assert.ok(!request.tools.includes(name), name);
    assert.ok(request.tools.includes("read") && request.tools.includes(POWERSHELL_TOOL), JSON.stringify(request.tools));
  }
  // Plan does not offer write at all, so Pi refuses the call before any policy runs.
  assert.match(seen[1].results[0], /Tool write not found|Plan mode is read-only/);
  await assert.rejects(fs.stat(f.file("early.txt")), { code: "ENOENT" });

  // The cards carried the plan text and the stored plan artifact (revision 1, then 2).
  assert.equal(cards.length, 2);
  assert.match(cards[0].title, /^北辰计划 · Plan · [a-z\d][a-z\d._-]*#1$/i);
  assert.match(cards[0].prefill, /Add a notes file/);
  assert.match(cards[1].title, /#2$/);
  assert.match(cards[1].prefill, /Notes v2/);
  // The feedback went back to the model in the same turn.
  assert.match(seen[2].results[0], /keep planning[\s\S]*Also verify the file\./);
  // After approval the next request offered edits again, without the plan tool, and the write ran without a card.
  assert.match(seen[3].results[0], /approved the plan[\s\S]*Accept Edits/);
  assert.ok(seen[3].tools.includes("write") && seen[3].tools.includes(POWERSHELL_TOOL), JSON.stringify(seen[3].tools));
  assert.ok(!seen[3].tools.includes(PLAN_TOOL));
  assert.equal(await fs.readFile(f.file("planned.txt"), "utf8"), "planned\n");
  assert.equal(client.confirms().length, 0);
  assert.equal(model.requests.length, 5);
  assert.equal(client.pid, pid, "the same Pi process planned and implemented");

  await client.close();
  const store = new ArtifactStore({ databasePath: artifactDatabase });
  let stored, latest;
  try {
    [stored] = await store.list({ root: await fs.realpath(f.cwd), sessionId: f.session.id });
    latest = await store.read({ root: await fs.realpath(f.cwd), sessionId: f.session.id }, stored.id);
  } finally { store.close(); }
  assert.equal(stored.kind, "plan");
  assert.equal(stored.revision, 2);
  assert.deepEqual(latest.content.sections.map((section) => section.title), ["Write the file", "Verify"]);
});

test("allow, ask and deny rules apply on top of the mode in the running Pi and change without a restart", {
  skip: !windowsOnly, timeout: 120_000,
}, async (t) => {
  const f = await nativeToolsFixture(t, { files: { "notes.md": "notes\n", "docs/guide.md": "guide\n" } });
  const channels = createModeChannels(path.join(f.scratch, "app-data", "permission-modes"));
  const rules = { deny: ["Edit(private/**)"], ask: ["PowerShell(Remove-Item*)"], allow: ["PowerShell(Get-Date*)", "Edit(docs/**)"] };
  const channel = channels.open("bypass", rules);
  const client = await f.start("manual", { env: { BEICHEN_WORKBENCH_PERMISSION_CHANNEL: channel.file } });

  // Deny wins even in Bypass.
  const denied = await client.tool("write", { path: "private/key.txt", content: "secret\n" });
  assert.match(denied.decision.reason, /Your permission rule denies this: Deny Edit\(private\/\*\*\)/);
  await assert.rejects(fs.stat(f.file("private/key.txt")), { code: "ENOENT" });
  // Ask asks even in Bypass, and the card names the rule.
  const asked = await client.tool(POWERSHELL_TOOL, { command: "Remove-Item -LiteralPath notes.md" }, { answer: false });
  assert.match(asked.prompt.message, /^规则 · Rule: ask PowerShell\(Remove-Item\*\)$/m);
  assert.equal(await fs.readFile(f.file("notes.md"), "utf8"), "notes\n");

  // In Manual an allow rule lets a matching single command and matching edits run without a card.
  channel.write({ mode: "manual" });
  const allowed = await client.tool(POWERSHELL_TOOL, { command: "Get-Date -Format yyyy" });
  assert.equal(allowed.result.details.exitCode, 0);
  const edited = await client.tool("write", { path: "docs/new.md", content: "new\n" });
  assert.ok(edited.result, text(edited));
  // A compound command is not covered by an allow rule, and a protected path still asks.
  const compound = await client.tool(POWERSHELL_TOOL, { command: "Get-Date; Set-Content x.txt y" }, { answer: false });
  assert.ok(compound.prompt);
  const protectedEdit = await client.tool("write", { path: "docs/.env", content: "TOKEN=x\n" }, { answer: false });
  assert.match(protectedEdit.prompt.message, /Sensitive: docs\/\.env \(secrets\)/);
  // Outside the rule, Manual asks as before.
  const outside = await client.tool("write", { path: "notes2.md", content: "n\n" }, { answer: false });
  assert.ok(outside.prompt);

  // Rules change live: drop the deny rule and the next call follows the mode again.
  channel.write({ mode: "bypass", rules: { deny: [], ask: [], allow: [] } });
  const now = await client.tool("write", { path: "private/key.txt", content: "secret\n" });
  assert.ok(now.result, text(now));
});
