import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

/*
 * Static guards for the wave-3 shell fixes (R5-P0-2, R5-P1-9, R5-P2-7, R5-P2-12, A-P2-11). The desktop tests prove the
 * behavior; these keep the causes from coming back through a copy or stylesheet edit.
 */

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const walk = (dir, extensions) => fs.readdirSync(path.join(root, dir), { withFileTypes: true })
  .flatMap((entry) => entry.isDirectory() ? walk(path.join(dir, entry.name), extensions)
    : extensions.some((extension) => entry.name.endsWith(extension)) ? [path.join(dir, entry.name)] : []);

test("the title bar never warns that a session has no worktree", () => {
  const app = read("src/App.tsx");
  assert(!/No worktree|无工作树|Unverified|沙箱未验证/.test(app), "App.tsx has no always-on worktree or sandbox badge label");
});

test("Chinese copy puts no space before full-width punctuation", () => {
  const offenders = [];
  for (const file of walk("src", [".ts", ".tsx"])) {
    read(file).split(/\r?\n/).forEach((line, index) => {
      // A Chinese letter, a space, then full-width punctuation (the gap seen in "（429）。").
      if (/[一-鿿][ \t]+[，。；：！？）、]/.test(line)) offenders.push(`${file}:${index + 1}`);
    });
  }
  assert.deepEqual(offenders, []);
});

test("the shell strings name no engineering terms", () => {
  const files = ["src/shell/EnvironmentPopover.tsx", "src/shell/shellCopy.ts", "src/workbenchCopy.ts", "src/app/appCopy.ts"];
  for (const file of files) {
    const text = read(file);
    assert(!/AppContainer|telemetry|exited with code|S-1-15/i.test(text), `${file} shows no engineering term`);
  }
});

test("art themes ship as WebP", () => {
  const assets = fs.readdirSync(path.join(root, "src/assets"));
  assert(assets.filter((name) => name.endsWith(".png")).length === 0, "no PNG art in src/assets");
  for (const name of assets.filter((item) => item.endsWith(".webp"))) {
    assert(fs.statSync(path.join(root, "src/assets", name)).size < 150_000, `${name} stays small`);
  }
  for (const file of ["src/styles.css", "src/workbenchTheme.css"]) assert(!/assets\/[\w-]+\.png/.test(read(file)), `${file} points at WebP`);
});

test("legacy composer rules no longer fight the shell's", () => {
  const legacy = read("src/workbench.css");
  assert(!/\.wb-conversation \.composer:focus-within\s*\{[^}]*accent/.test(legacy), "no accent focus border on the composer");
  assert(!/\.wb-message-fork-slot\s*\{[^}]*padding-inline-end/.test(legacy), "the fork slot does not narrow the reading column");
  assert(!/\.composer-zone\s*\{[^}]*position:\s*absolute/.test(read("src/styles.css")), "the composer zone is in flow");
});
