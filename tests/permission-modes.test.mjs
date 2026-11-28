import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { createPermissionModes, parsePlanTitle } = require("../electron/workbench/permission-modes.cjs");
const { createModeChannels, readModeChannel, effectiveMode } = require("../electron/workbench/permission-mode-channel.cjs");
const NO_RULES = { deny: [], ask: [], allow: [] };

function scratch(t) {
  const base = fs.realpathSync(os.tmpdir());
  const directory = fs.mkdtempSync(path.join(base, "beichen-permission-modes-"));
  t.after(() => {
    const real = fs.realpathSync(directory);
    assert.equal(path.dirname(real).toLowerCase(), base.toLowerCase());
    fs.rmSync(real, { recursive: true, force: true });
  });
  return directory;
}

function harness(t, { mode = "plan", settings = {} } = {}) {
  const directory = scratch(t);
  const life = { stop: null, transition: null, generation: 1 };
  const answers = [];
  let stored = settings;
  const cwd = path.join(directory, "project");
  fs.mkdirSync(cwd);
  const config = { surface: "codex", routeTier: "full", cwd, permissionMode: mode };
  const backend = { config, child: {}, async command({ type }) { assert.equal(type, "get_state"); return { sessionId: "session-a" }; } };
  const record = { config, backend };
  let channelFile;
  const modes = createPermissionModes({
    directory: path.join(directory, "modes"),
    runtime: () => ({ life: () => life }),
    readAppSettings: () => stored,
    writeAppSettings: (update) => { stored = update(stored); },
    workspaceToolsEnabled: (value) => value.surface === "codex" && value.routeTier === "full",
    // The answer must reach Pi only after the channel holds the chosen mode.
    raw: async (_record, payload) => { answers.push({ payload, modeAtAnswer: readModeChannel(channelFile)?.mode }); },
  });
  const binding = modes.bindBackend(record, backend);
  channelFile = binding.environment.BEICHEN_WORKBENCH_PERMISSION_CHANNEL;
  return { directory, life, answers, record, backend, modes, binding, channelFile, settings: () => stored };
}

const planCard = (id, title = "北辰计划 · Plan · plan-1#2") => ({ type: "extension_ui_request", id, method: "editor", title, prefill: "# Plan" });

test("the mode channel is written atomically, bound to the Plan session and fails closed to Manual", (t) => {
  const directory = scratch(t);
  fs.writeFileSync(path.join(directory, `mode-${"a".repeat(32)}.json`), "{}");
  fs.writeFileSync(path.join(directory, "keep.txt"), "x");
  const channels = createModeChannels(directory);
  // Files of an earlier run of this profile are gone; nothing else is touched.
  assert.deepEqual(fs.readdirSync(directory), ["keep.txt"]);
  const channel = channels.open("accept-edits");
  assert.deepEqual(readModeChannel(channel.file), { mode: "accept-edits", sessionId: null, seq: 1, rules: NO_RULES });
  assert.deepEqual(effectiveMode(channel.file, "s", "bypass"), { mode: "accept-edits", seq: 1, rules: NO_RULES });
  channel.write({ mode: "plan", sessionId: "s" });
  assert.equal(effectiveMode(channel.file, "s", "auto").mode, "plan");
  assert.deepEqual(effectiveMode(channel.file, "other", "auto"), { mode: "manual", seq: 2, otherSession: true, rules: NO_RULES });
  // A session id is kept only for Plan.
  assert.deepEqual(channel.write({ mode: "auto", sessionId: "s" }), { mode: "auto", sessionId: null, seq: 3, rules: NO_RULES });
  assert.throws(() => channel.write({ mode: "yolo" }), /权限模式无效/);
  fs.writeFileSync(channel.file, JSON.stringify({ v: 1, mode: "bypass", sessionId: null, seq: 0 }));
  assert.equal(effectiveMode(channel.file, "s", "auto").mode, "manual");
  fs.writeFileSync(channel.file, "{torn");
  assert.deepEqual(effectiveMode(channel.file, "s", "auto"), { mode: "manual", seq: -1, unreadable: true, rules: NO_RULES });
  // Without a channel (Mission workers) the launch mode applies, and an unknown one is Manual.
  assert.equal(effectiveMode(undefined, "s", "auto").mode, "auto");
  assert.equal(effectiveMode(undefined, "s", "nope").mode, "manual");
  channel.close();
  assert.equal(fs.existsSync(channel.file), false);
  assert.throws(() => channel.write({ mode: "manual" }), /closed/);
  assert.equal(fs.readdirSync(directory).filter((name) => name.endsWith(".tmp")).length, 0);
});

test("a picked mode switches the running Pi in place, Plan binds to the actual session and Bypass stays locked", async (t) => {
  const h = harness(t, { mode: "manual" });
  assert.deepEqual(h.binding.tools, ["beichen_submit_plan"]);
  assert.equal(readModeChannel(h.channelFile).mode, "manual");
  const config = await h.modes.switchMode(h.record, "plan");
  assert.equal(config.permissionMode, "plan");
  assert.deepEqual(readModeChannel(h.channelFile), { mode: "plan", sessionId: "session-a", seq: 2, rules: NO_RULES });
  // Plan is never remembered.
  assert.equal(h.settings().defaults?.permissionMode, undefined);
  await h.modes.switchMode(h.record, "accept-edits");
  assert.equal(h.record.config.permissionMode, "accept-edits");
  assert.equal(h.settings().defaults.permissionMode, "accept-edits");
  await assert.rejects(h.modes.switchMode(h.record, "bypass"), { code: "permission_bypass_locked" });
  assert.equal(readModeChannel(h.channelFile).mode, "accept-edits");
  // Stop fences mode changes until it is done.
  h.life.stop = Promise.resolve();
  await assert.rejects(h.modes.switchMode(h.record, "auto"), { code: "permission_mode_stopping" });
  h.life.stop = null;
  // A Plan switch whose session changed while it asked Pi is refused.
  h.backend.command = async () => { h.life.generation++; return { sessionId: "session-b" }; };
  await assert.rejects(h.modes.switchMode(h.record, "plan"), { code: "permission_mode_scope_changed" });
  assert.equal(readModeChannel(h.channelFile).mode, "accept-edits");
  // Without a running Pi the caller restarts instead.
  h.backend.child = null;
  assert.equal(await h.modes.switchMode(h.record, "auto"), undefined);
  h.binding.close();
  assert.equal(fs.existsSync(h.channelFile), false);
  assert.equal(h.backend.permissionChannel, undefined);
});

test("only the desktop answers a plan card: approval switches the mode before Pi hears it, Stop refuses it", async (t) => {
  const h = harness(t);
  assert.deepEqual(parsePlanTitle("北辰计划 · Plan · plan-1#2"), { artifact: { id: "plan-1", revision: 2 } });
  assert.deepEqual(parsePlanTitle("北辰计划 · Plan"), { artifact: null });
  assert.equal(parsePlanTitle("工作台权限 · write"), undefined);
  h.modes.trackDialog(h.record, h.backend, { type: "extension_ui_request", id: "confirm-1", method: "confirm", title: "北辰计划 · Plan" });
  h.modes.trackDialog(h.record, h.backend, planCard("card-1"));
  assert.equal(h.modes.isPlanDialog(h.record, "confirm-1"), false);
  assert.equal(h.modes.isPlanDialog(h.record, "card-1"), true);

  await assert.rejects(h.modes.decide(h.record, { id: "card-x", decision: "accept-edits" }), { code: "plan_decision_unknown" });
  await assert.rejects(h.modes.decide(h.record, { id: "card-1", decision: "bypass" }), { code: "plan_decision_invalid" });
  h.life.stop = Promise.resolve();
  await assert.rejects(h.modes.decide(h.record, { id: "card-1", decision: "accept-edits" }), { code: "plan_decision_stopped" });
  assert.equal(readModeChannel(h.channelFile).mode, "plan");
  assert.equal(h.answers.length, 0);
  h.life.stop = null;

  const feedback = await h.modes.decide(h.record, { id: "card-1", decision: "keep-planning", feedback: `  more tests ${"x".repeat(9000)}` });
  assert.equal(feedback.permissionMode, "plan");
  assert.equal(h.answers[0].modeAtAnswer, "plan");
  const sent = JSON.parse(h.answers[0].payload.value);
  assert.equal(sent.decision, "keep-planning");
  assert.equal(sent.feedback.length, 8000);
  assert.ok(sent.feedback.startsWith("more tests"));
  // An answered card cannot be answered again.
  await assert.rejects(h.modes.decide(h.record, { id: "card-1", decision: "accept-edits" }), { code: "plan_decision_unknown" });

  h.modes.trackDialog(h.record, h.backend, planCard("card-2"));
  const approved = await h.modes.decide(h.record, { id: "card-2", decision: "accept-edits", feedback: "ignored" });
  assert.equal(approved.permissionMode, "accept-edits");
  assert.deepEqual(JSON.parse(h.answers[1].payload.value), { decision: "accept-edits" });
  assert.equal(h.answers[1].modeAtAnswer, "accept-edits");
  // Approving is only possible while planning.
  h.modes.trackDialog(h.record, h.backend, planCard("card-3"));
  await assert.rejects(h.modes.decide(h.record, { id: "card-3", decision: "manual" }), { code: "plan_decision_not_planning" });
  // A card of an earlier Pi process of this window is not answerable.
  h.record.backend = { ...h.backend };
  assert.equal(h.modes.isPlanDialog(h.record, "card-3"), false);
});

test("an approval card the extension settled after a mode change is closed for the runtime too", async (t) => {
  const h = harness(t, { mode: "manual" });
  const nonce = "0123456789abcdef01234567";
  h.modes.trackDialog(h.record, h.backend, { type: "extension_ui_request", id: "dialog-7", method: "confirm", title: "工作台权限 · write",
    message: `允许这一次操作？\n\nnotes.md\n\n审批 · Approval: ${nonce}\n\n差异 · Diff:\n+x` });
  // Unknown names and other status keys change nothing.
  h.modes.trackDialog(h.record, h.backend, { type: "extension_ui_request", id: "s1", method: "setStatus", statusKey: "beichen.approval",
    statusText: `settled ${"f".repeat(24)} allow auto` });
  h.modes.trackDialog(h.record, h.backend, { type: "extension_ui_request", id: "s2", method: "setStatus", statusKey: "other",
    statusText: `settled ${nonce} allow auto` });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.answers.length, 0);
  h.modes.trackDialog(h.record, h.backend, { type: "extension_ui_request", id: "s3", method: "setStatus", statusKey: "beichen.approval",
    statusText: `settled ${nonce} allow accept-edits` });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(h.answers.map((answer) => answer.payload), [{ type: "extension_ui_response", id: "dialog-7", cancelled: true }]);
});

test("a denial note is stored for its card before the card is answered, once, and never during Stop", async (t) => {
  const h = harness(t, { mode: "manual" });
  const nonce = "abcdefabcdefabcdefabcdef";
  const { takeComment } = require("../electron/workbench/permission-mode-channel.cjs");
  h.modes.trackDialog(h.record, h.backend, { type: "extension_ui_request", id: "dialog-9", method: "confirm", title: "工作台权限 · write",
    message: `允许这一次操作？\n\nnotes.md\n\n审批 · Approval: ${nonce}` });
  await assert.rejects(h.modes.denyWithComment(h.record, { id: "dialog-x", comment: "no" }), { code: "approval_comment_unknown" });
  h.life.stop = Promise.resolve();
  await assert.rejects(h.modes.denyWithComment(h.record, { id: "dialog-9", comment: "no" }), { code: "approval_comment_stopping" });
  assert.equal(takeComment(h.channelFile, nonce), undefined);
  h.life.stop = null;
  // The note must exist when the extension sees the denial: check it from inside the answer.
  let atAnswer;
  const answers = [];
  h.record.approvalCards.ids.set(nonce, "dialog-9");
  const raw = async (_record, payload) => { atAnswer = fs.readFileSync(`${h.channelFile}.comment-${nonce}`, "utf8"); answers.push(payload); };
  // A second instance whose answer checks that the note is already stored.
  const { createPermissionModes } = require("../electron/workbench/permission-modes.cjs");
  const inspecting = createPermissionModes({ directory: path.join(h.directory, "modes-2"), runtime: () => ({ life: () => h.life }),
    readAppSettings: () => ({}), writeAppSettings: () => {}, workspaceToolsEnabled: () => true, raw });
  const binding = inspecting.bindBackend(h.record, h.backend);
  inspecting.trackDialog(h.record, h.backend, { type: "extension_ui_request", id: "dialog-9", method: "confirm", title: "工作台权限 · write",
    message: `允许这一次操作？\n\n审批 · Approval: ${nonce}` });
  const file = binding.environment.BEICHEN_WORKBENCH_PERMISSION_CHANNEL;
  h.channelFile = file;
  assert.equal(await inspecting.denyWithComment(h.record, { id: "dialog-9", comment: `  Edit the test instead.${" x".repeat(1500)}` }), true);
  assert.ok(atAnswer.startsWith("Edit the test instead."));
  assert.equal(atAnswer.length, 2000);
  assert.deepEqual(answers, [{ type: "extension_ui_response", id: "dialog-9", confirmed: false }]);
  assert.ok(takeComment(file, nonce).startsWith("Edit the test instead."));
  assert.equal(takeComment(file, nonce), undefined, "a note is read once");
  await assert.rejects(inspecting.denyWithComment(h.record, { id: "dialog-9", comment: "again" }), { code: "approval_comment_unknown" });
  binding.close();
  assert.deepEqual(fs.readdirSync(path.join(h.directory, "modes-2")), []);
});

test("changed permission rules reach the running Pi's channel and keep its mode and Plan session", async (t) => {
  const h = harness(t, { mode: "manual" });
  await h.modes.switchMode(h.record, "plan");
  assert.equal(h.modes.publishRules(h.record, { deny: ["Edit(./private/**)"], ask: ["Bash(x)"], allow: [] }), true);
  assert.deepEqual(readModeChannel(h.channelFile), { mode: "plan", sessionId: "session-a", seq: 3,
    rules: { deny: ["Edit(private/**)"], ask: [], allow: [] } });
  // A later mode change keeps the rules.
  await h.modes.switchMode(h.record, "auto");
  assert.deepEqual(readModeChannel(h.channelFile).rules, { deny: ["Edit(private/**)"], ask: [], allow: [] });
  h.record.backend = { ...h.backend, permissionChannel: undefined };
  assert.equal(h.modes.publishRules(h.record, { deny: [] }), false, "a window without a running channel is skipped");
});
