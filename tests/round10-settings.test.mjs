import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { scheduleText } from "../src/automationPanelState.ts";
import { automationCopy } from "../src/automationPanelCopy.ts";
import { sandboxToolsCopy } from "../src/sandboxToolsCopy.ts";

const copyOf = (locale) => automationCopy(locale);

test("a schedule is described in words, in both languages", () => {
  const en = copyOf("en"), zh = copyOf("zh");
  assert.equal(scheduleText(en, { kind: "calendar", timeZone: "UTC", minuteOfDay: 9 * 60 }), "Daily at 09:00");
  assert.equal(scheduleText(en, { kind: "calendar", timeZone: "UTC", minuteOfDay: 9 * 60 + 5, weekdays: [1, 3] }), "Mon, Wed at 09:05");
  assert.equal(scheduleText(en, { kind: "interval", everyMinutes: 30 }), "Every 30 min");
  assert.equal(scheduleText(zh, { kind: "calendar", timeZone: "UTC", minuteOfDay: 540, weekdays: [1, 3] }), "一、三 09:00");
  assert.equal(scheduleText(zh, { kind: "interval", everyMinutes: 30 }), "每 30 分钟");
});

test("the sandbox tools explanation is said once, above the list, in both languages", () => {
  assert.match(sandboxToolsCopy.en.legend, /never write/);
  assert.match(sandboxToolsCopy.zh.legend, /[一-鿿]/);
  const source = fs.readFileSync(new URL("../src/WorkbenchSandboxTools.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(source, /text\.consequence\[item\.state\]/, "no per-row repeat of the consequence");
});

test("the provider choice survives leaving the Models page and the Connect button never signs in to a hidden default", () => {
  const page = fs.readFileSync(new URL("../src/settings/pages/ModelsPage.tsx", import.meta.url), "utf8");
  assert.match(page, /props\.providerPicked \?\? pickedHere/);
  assert.match(page, /onClick=\{chooseProvider\}/);
  assert.doesNotMatch(page, /data-action="connect-model"[^>]*onClick=\{props\.onConnect\}/);
  const css = fs.readFileSync(new URL("../src/settings/settings.css", import.meta.url), "utf8");
  assert.match(css, /\.wb-provider-list \{ max-height: 332px; overflow-y: auto;/);
});
