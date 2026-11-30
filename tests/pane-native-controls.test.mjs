import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => entry.isDirectory() ? walk(path.join(dir, entry.name)) : [path.join(dir, entry.name)]);
const files = walk("src");

// The kit select is MenuSelect. Native selects left in the panes are styled by the pane rule in workbench.css; the
// count may only go down, so a new pane control cannot bring the OS popup back.
test("native <select> in panes has none left", () => {
  const found = files.filter((file) => file.endsWith(".tsx") && !/src[\\/](design|settings[\\/]controls)/.test(file))
    .flatMap((file) => [...fs.readFileSync(file, "utf8").matchAll(/<select[\s>]/g)].map(() => file));
  assert.ok(found.length <= 0, `${found.length} native selects outside the kit (limit 0)`);
});

test("pane textareas have no resize grip and pane selects carry the kit chevron", () => {
  const css = files.filter((file) => file.endsWith(".css") && !/settings/.test(file)).map((file) => [file, fs.readFileSync(file, "utf8")]);
  const gripped = css.filter(([file, text]) => /^(?!.*(permissions|styles)\.css)/.test(file) && /textarea[^{]*\{[^}]*resize:\s*vertical/.test(text)).map(([file]) => file);
  assert.deepEqual(gripped, []);
  const workbench = fs.readFileSync("src/workbench.css", "utf8");
  assert.match(workbench, /:where\(select\)[\s\S]*appearance:\s*none/);
  assert.match(workbench, /\.wb-inspector\.wb-inspector select/);
});

test("not being in a worktree is quiet text in the project pane", () => {
  const panel = fs.readFileSync("src/WorkbenchProjectEnvironment.tsx", "utf8");
  assert.match(panel, /quiet \? undefined : "wait"/);
  const copy = fs.readFileSync("src/projectEnvironmentCopy.ts", "utf8");
  assert.doesNotMatch(copy, /A Git worktree is required/);
});

test("the pane select is the kit MenuSelect fed by option children", () => {
  const kit = fs.readFileSync("src/design/MenuSelect.tsx", "utf8");
  assert.match(kit, /export function PaneSelect/);
  assert.match(kit, /disabled: element\.props\.disabled/);
  const helper = fs.readFileSync("tests/helpers/kit-select.cjs", "utf8");
  assert.match(helper, /option:/);
});
