import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const read = (file) => fs.readFileSync(new URL(file, import.meta.url), "utf8");

test("forced colors: the Customize search placeholder is never the system's green GrayText (A8-P2-4)", () => {
  const css = read("../src/plugins/plugins.css");
  const block = css.slice(css.indexOf("@media (forced-colors: active)"));
  assert.match(block, /\.pl-search input::placeholder\s*\{\s*color:\s*ButtonText/);
});

test("the dock tab label leaves room for the close mark while it shows (C10-P2-2)", () => {
  const css = read("../src/workbench-dock/dockSurface.css");
  assert.match(
    css,
    /\.app-shell\.workbench-shell \.wb-dock-tab(?:\[data-active="true"\])? button\[role="tab"\]\s*\{\s*padding-inline(?:-end)?:\s*(?:8px\s+)?24px/,
  );
});
