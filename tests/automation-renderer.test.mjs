import assert from "node:assert/strict";
import test from "node:test";

import { automationTriggerDraft, automationTriggers, canApproveAutomation, canCancelAutomation } from "../src/automationPanelState.ts";

test("editor round-trips a civil schedule, selected weekdays and explicit trigger sources", () => {
  const expected = {
    schedule: { kind: "calendar", timeZone: "America/Los_Angeles", minuteOfDay: 90, weekdays: [0, 4] },
    gitRef: "refs/heads/main", paths: ["src/entry.ts", "docs/guide.md"], webhook: true,
  };
  const draft = automationTriggerDraft(expected);
  assert.equal(draft.wallTime, "01:30");
  assert.deepEqual(automationTriggers(draft), expected);
  assert.deepEqual(automationTriggers({ ...automationTriggerDraft(), scheduleMode: "interval", interval: "15" }),
    { schedule: { kind: "interval", everyMinutes: 15 } });
  assert.throws(() => automationTriggers({ ...draft, wallTime: "24:00" }), /invalid_schedule/);
});

test("operator controls follow actual receipt state and incomplete review evidence", () => {
  const receipt = { state: "running" };
  assert.equal(canCancelAutomation(receipt), true);
  assert.equal(canCancelAutomation({ state: "cancelling" }), false);
  assert.equal(canCancelAutomation({ state: "succeeded" }), false);

  const item = { state: "pending", receipt: { state: "succeeded" }, report: {}, diff: { truncated: false } };
  assert.equal(canApproveAutomation(item), true);
  assert.equal(canApproveAutomation({ ...item, state: "approved" }), false);
  assert.equal(canApproveAutomation({ ...item, receipt: { state: "failed" } }), false);
  assert.equal(canApproveAutomation({ ...item, diff: { truncated: true } }), false);
  assert.equal(canApproveAutomation({ ...item, report: { resourcesHeld: true } }), false);
});
