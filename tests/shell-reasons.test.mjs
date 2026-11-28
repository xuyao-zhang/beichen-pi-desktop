import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { shellReasonText } from "../src/shellReasons.ts";

test("every native shell restriction has an English wording for the English UI", () => {
  const host = fs.readFileSync(new URL("../electron/workbench/powershell-host.cjs", import.meta.url), "utf8");
  const reasons = [...host.matchAll(/"([^"\n]*[一-鿿][^"\n]*)"/gu)].map((match) => match[1])
    .filter((reason) => !reason.includes("${") && !reason.endsWith("："));
  assert(reasons.length >= 2, "restriction strings found in the host");
  for (const reason of reasons) {
    const english = shellReasonText(reason, "en");
    assert.notEqual(english, reason, "missing English wording for: " + reason);
    assert.doesNotMatch(english, /[一-鿿]/u);
    assert.equal(shellReasonText(reason, "zh"), reason, "Chinese UI keeps the original wording");
  }
  assert.equal(shellReasonText("Custom host reason", "en"), "Custom host reason");
  assert.equal(shellReasonText(undefined, "en"), undefined);
});
