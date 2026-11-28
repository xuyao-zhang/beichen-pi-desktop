import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const tests = path.resolve(import.meta.dirname);

// Electron ignores process.exitCode and app.quit() exits 0, so a desktop test that records a failure in its
// report must also exit non-zero; otherwise a failed run looks like a pass to every runner.
test("every desktop test that ends with app.quit() turns a recorded failure into a non-zero exit", () => {
  const offenders = [];
  for (const name of fs.readdirSync(tests).filter((file) => file.endsWith("-electron.cjs"))) {
    const text = fs.readFileSync(path.join(tests, name), "utf8");
    if (!/\bapp\.quit\(\)/.test(text)) continue;
    const failsLoudly = /app\.on(?:ce)?\("(?:will-)?quit",[^\n]*app\.exit\(/.test(text) || /desktopFixture\(|launchVisualWorkbench\(/.test(text);
    if (!failsLoudly) offenders.push(name);
  }
  assert.deepEqual(offenders, []);
});
