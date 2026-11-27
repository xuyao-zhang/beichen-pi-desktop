import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { latestOccurrence, nextOccurrence, validateSchedule } from "../electron/automations/schedule.cjs";
import { AutomationStore } from "../electron/automations/store.cjs";

const instant = (text) => Date.parse(text);
const iso = (time) => new Date(time).toISOString().slice(0, 16);
const step = 60_000;

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "beichen-automation-store-"));
  const project = path.join(root, "project");
  const other = path.join(root, "other");
  await fs.mkdir(project);
  await fs.mkdir(other);
  const databasePath = path.join(root, "state", "automation.sqlite");
  let store = new AutomationStore(databasePath);
  t.after(async () => {
    store.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  return {
    project, other, databasePath,
    get store() { return store; },
    reopen() {
      store.close();
      store = new AutomationStore(databasePath);
    },
  };
}

function setup(triggers) {
  return {
    title: "Review test coverage", role: "reviewer", instructions: "Read changes and prepare a report.",
    selection: { provider: "fixture", modelId: "registry/model", thinkingLevel: "medium" },
    triggers,
  };
}

test("calendar chooses one early fold occurrence and skips a gap or an absent calendar day", () => {
  const spring = validateSchedule({ kind: "calendar", timeZone: "America/Los_Angeles", minuteOfDay: 150 });
  const march7 = instant("2026-03-07T11:00:00Z");
  assert.equal(iso(nextOccurrence(spring, march7, march7)), "2026-03-09T09:30");
  const fall = validateSchedule({ kind: "calendar", timeZone: "America/Los_Angeles", minuteOfDay: 90 });
  const utcBeforeFold = instant("2026-11-01T08:00:00Z");
  const first = nextOccurrence(fall, utcBeforeFold, utcBeforeFold);
  assert.equal(iso(first), "2026-11-01T08:30");
  assert.equal(iso(nextOccurrence(fall, utcBeforeFold, first)), "2026-11-02T09:30");
  assert.equal(iso(latestOccurrence(fall, utcBeforeFold, instant("2026-11-01T09:45:00Z"))), "2026-11-01T08:30");
  const weekly = validateSchedule({ kind: "calendar", timeZone: "Pacific/Apia", minuteOfDay: 9 * 60, weekdays: [5] });
  const skipped = instant("2011-12-29T23:00:00Z");
  assert.equal(iso(nextOccurrence(weekly, skipped, skipped)), "2012-01-05T19:00");
  assert.throws(() => validateSchedule({ kind: "calendar", timeZone: "Planet/Mars", minuteOfDay: 60 }), /invalid_time_zone/);
  assert.throws(() => validateSchedule({ kind: "interval", everyMinutes: 0 }), /invalid_schedule/);
});

test("one due receipt per occurrence survives restart and clock movement, with explicit offline coalescing", async (t) => {
  const db = await fixture(t);
  const initial = instant("2026-11-24T01:30:04Z");
  const spec = setup({ schedule: { kind: "interval", everyMinutes: 5 } });
  const paused = db.store.create(db.project, spec, initial);
  assert.equal(paused.enabled, false);
  assert.equal(paused.nextDueAt, undefined);
  assert.deepEqual(db.store.collectDue(initial + 60 * step), []);
  const ready = db.store.setEnabled(paused.id, db.project, paused.revision, true, initial);
  assert.equal(ready.nextDueAt, initial + 5 * step);
  assert.deepEqual(db.store.collectDue(ready.nextDueAt - 1), []);
  const due = db.store.collectDue(initial + 17 * step);
  assert.equal(due.length, 1);
  assert.equal(due[0].state, "queued");
  assert.deepEqual(due[0].trigger, { kind: "schedule", scheduledAt: initial + 15 * step, coalescedFrom: initial + 5 * step });
  db.reopen();
  assert.deepEqual(db.store.collectDue(initial + 17 * step), []);
  assert.deepEqual(db.store.collectDue(initial + 5 * step), []);
  assert.equal(db.store.receipts({ jobId: ready.id }).length, 1);
  const [second] = db.store.collectDue(initial + 20 * step);
  assert.equal(second.trigger.scheduledAt, initial + 20 * step);
  assert.notEqual(second.id, due[0].id);

  const current = db.store.job(ready.id);
  const disabled = db.store.setEnabled(ready.id, db.project, current.revision, false, initial + 21 * step);
  assert.ok(db.store.receipts({ jobId: ready.id }).every((receipt) => receipt.issue === "job_paused"));
  assert.deepEqual(db.store.collectDue(initial + 240 * step), []);
  const restarted = db.store.setEnabled(ready.id, db.project, disabled.revision, true, initial + 240 * step);
  assert.equal(restarted.nextDueAt, initial + 245 * step);
});

test("durably deduplicates watch transitions and prevents stale or cross-project configuration changes", async (t) => {
  const db = await fixture(t);
  const draft = db.store.create(db.project, setup({ paths: ["src/item.ts"], gitRef: "refs/heads/main" }));
  const active = db.store.setEnabled(draft.id, db.project, draft.revision, true);
  assert.throws(() => db.store.setEnabled(draft.id, db.other, active.revision, false), /automation_not_found/);
  assert.throws(() => db.store.setEnabled(draft.id, db.project, draft.revision, false), /stale_automation/);
  assert.throws(() => db.store.observe(active.id, active.revision, "file", "unauthorized.ts", "a".repeat(64)), /invalid_observation_target/);
  assert.equal(db.store.observe(active.id, active.revision, "file", "src/item.ts", "a".repeat(64)), undefined);
  const changed = db.store.observe(active.id, active.revision, "file", "src/item.ts", "b".repeat(64));
  db.reopen();
  assert.equal(db.store.observe(active.id, active.revision, "file", "src/item.ts", "b".repeat(64)), undefined);
  const reverted = db.store.observe(active.id, active.revision, "file", "src/item.ts", "a".repeat(64));
  assert.notEqual(changed.id, reverted.id);
  assert.deepEqual(db.store.receipts({ projectRoot: db.other }), []);

  const updated = db.store.update(active.id, db.project, active.revision, { ...setup({ paths: ["later.txt"] }), role: "executor" });
  assert.equal(updated.enabled, false);
  assert.equal(updated.role, "executor");
  assert.ok(db.store.receipts({ jobId: active.id }).every((receipt) => receipt.issue === "job_changed"));
  assert.equal(db.store.observe(active.id, active.revision, "file", "src/item.ts", "c".repeat(64)), undefined);
  assert.throws(() => db.store.create(db.project, setup({ paths: [".git/hooks"] })), /invalid_watch_file/);
  assert.throws(() => db.store.create(db.project, setup({ paths: ["src/../work.ts"] })), /invalid_watch_file/);
  assert.throws(() => db.store.create(db.project, setup({ gitRef: "refs/heads/test@{1}" })), /invalid_git_ref/);
});

test("persists authenticated webhook identity without saving the token or event body", async (t) => {
  const db = await fixture(t);
  const draft = db.store.create(db.project, setup({ webhook: true }));
  const { job, token } = db.store.rotateWebhook(draft.id, db.project, draft.revision);
  assert.equal(job.hasWebhookSecret, true);
  const event = { id: job.id, token, digest: "a".repeat(64), bytes: 3, eventId: "event-01" };
  assert.throws(() => db.store.acceptWebhook(event), /webhook_unauthorized/);
  const active = db.store.setEnabled(job.id, db.project, job.revision, true);
  const first = db.store.acceptWebhook(event);
  assert.equal(first.duplicate, false);
  db.reopen();
  const replay = db.store.acceptWebhook(event);
  assert.equal(replay.duplicate, true);
  assert.equal(replay.receipt.id, first.receipt.id);
  assert.throws(() => db.store.acceptWebhook({ ...event, token: "z".repeat(43) }), /webhook_unauthorized/);
  assert.throws(() => db.store.acceptWebhook({ ...event, digest: "f".repeat(64) }), /webhook_event_conflict/);
  assert.equal((await fs.readFile(db.databasePath)).includes(Buffer.from(token)), false);
  const rotated = db.store.rotateWebhook(active.id, db.project, active.revision);
  assert.throws(() => db.store.acceptWebhook(event), /webhook_unauthorized/);
  assert.equal(db.store.acceptWebhook({ ...event, token: rotated.token }).receipt.id, first.receipt.id);
});
