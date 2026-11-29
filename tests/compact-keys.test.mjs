import assert from "node:assert/strict";
import test from "node:test";
import { compactKeys } from "../src/keyboard/compactKeys.ts";
import { shortcutRows } from "../src/keyboard/keymapTools.ts";

test("identical key captions are shown once", () => {
  assert.deepEqual(compactKeys([[["Ctrl", "-"]], [["Ctrl", "-"]]]), [[["Ctrl", "-"]]]);
  assert.deepEqual(compactKeys([[["Ctrl", "="]], [["Ctrl", "+"]]]), [[["Ctrl", "="]], [["Ctrl", "+"]]]);
});

test("a run of numbered shortcuts reads as one range", () => {
  const nine = Array.from({ length: 9 }, (_, index) => [["Ctrl", String(index + 1)]]);
  assert.deepEqual(compactKeys(nine), [[["Ctrl", "1–9"]]]);
  // Two keys are not a run, and a gap breaks one.
  assert.deepEqual(compactKeys([[["Ctrl", "1"]], [["Ctrl", "2"]]]), [[["Ctrl", "1"]], [["Ctrl", "2"]]]);
  assert.deepEqual(compactKeys([[["Ctrl", "1"]], [["Ctrl", "2"]], [["Ctrl", "4"]]]), [[["Ctrl", "1"]], [["Ctrl", "2"]], [["Ctrl", "4"]]]);
});

test("the cheat sheet rows show Zoom out once and Open session 1–9 as Ctrl 1–9", () => {
  const rows = shortcutRows("en", false);
  const zoomOut = rows.find((row) => row.id === "zoom-out");
  assert.ok(zoomOut, "Zoom out has a row");
  const captions = compactKeys(zoomOut.keys).map((sequence) => sequence.map((chord) => chord.join(" ")).join(", "));
  assert.equal(new Set(captions).size, captions.length, `Zoom out lists ${captions.join(" / ")}`);
  const sessions = rows.find((row) => row.id === "go-to-session");
  assert.ok(sessions, "Open session 1–9 has a row");
  assert.deepEqual(compactKeys(sessions.keys), [[["Ctrl", "1–9"]]]);
});
