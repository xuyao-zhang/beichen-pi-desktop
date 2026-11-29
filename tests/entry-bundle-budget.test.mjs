import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { budgetFailures, bundleBudget, ENTRY_BUDGET_BYTES, entryGraphs } from "../tools/bundle-budget.mjs";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const chunk = (fileName, bytes, extra = {}) => ({ type: "chunk", fileName, code: "x".repeat(bytes), imports: [], modules: {}, ...extra });

test("the budget counts the entry and its static imports, not dynamic chunks", () => {
  const bundle = {
    "index.js": chunk("index.js", 300, { isEntry: true, imports: ["vendor.js"], dynamicImports: ["settings.js"] }),
    "vendor.js": chunk("vendor.js", 150, { imports: ["shared.js"] }),
    "shared.js": chunk("shared.js", 20, { imports: ["vendor.js"] }),
    "settings.js": chunk("settings.js", 10_000),
    "index.css": { type: "asset", fileName: "index.css", source: "y".repeat(9_000) },
  };
  const [graph] = entryGraphs(bundle);
  assert.equal(graph.entry, "index.js");
  assert.equal(graph.bytes, 470, "entry + vendor + shared, each counted once despite the cycle");
  assert.deepEqual(graph.chunks.sort(), ["index.js", "shared.js", "vendor.js"]);
  assert.deepEqual(budgetFailures(bundle, 470), []);
  assert.match(budgetFailures(bundle, 469)[0], /index\.js with its static imports is 0\.47 kB, over the 0 kB budget/);
});

test("splitting the entry into static chunks does not get around the budget", () => {
  const whole = { "index.js": chunk("index.js", 900, { isEntry: true }) };
  const split = {
    "index.js": chunk("index.js", 300, { isEntry: true, imports: ["a.js", "b.js"] }),
    "a.js": chunk("a.js", 300),
    "b.js": chunk("b.js", 300),
  };
  assert.equal(budgetFailures(whole, 800).length, 1);
  assert.equal(budgetFailures(split, 800).length, 1);
});

test("the Vite plugin fails the build when the entry graph is over budget", () => {
  const errors = [];
  const context = { error: (message) => { errors.push(message); throw new Error(message); } };
  const plugin = bundleBudget({ budget: 100 });
  assert.equal(plugin.apply, "build");
  plugin.writeBundle.call(context, {}, { "index.js": chunk("index.js", 100, { isEntry: true }) });
  assert.equal(errors.length, 0);
  assert.throws(() => plugin.writeBundle.call(context, {}, { "index.js": chunk("index.js", 101, { isEntry: true }) }),
    /over the 0 kB budget/);
  // The source-map comment Vite appends is not counted as code.
  const mapped = chunk("index.js", 100, { isEntry: true });
  mapped.code += "\n//# sourceMappingURL=index.js.map";
  plugin.writeBundle.call(context, {}, { "index.js": mapped });
  assert.equal(errors.length, 1);
});

test("the production renderer entry graph stays under 500 kB and keeps deferred UI out of it", { timeout: 240_000 }, async () => {
  const { build } = await import("vite");
  const output = await build({ root, configFile: path.join(root, "vite.config.ts"), logLevel: "silent",
    build: { write: false, sourcemap: false, emptyOutDir: false } });
  const bundles = (Array.isArray(output) ? output : [output]).flatMap((item) => item.output);
  const bundle = Object.fromEntries(bundles.map((item) => [item.fileName, item]));
  const [graph] = entryGraphs(bundle);
  assert.ok(graph, "the build has an entry chunk");
  assert.ok(graph.bytes <= ENTRY_BUDGET_BYTES, `entry graph ${graph.bytes} bytes > ${ENTRY_BUDGET_BYTES}`);
  // These surfaces are not needed for the first paint; a static import from the shell would pull them back in.
  const deferred = ["src/app/SettingsPanel.tsx", "src/app/TokenDrawer.tsx", "src/app/AppModals.tsx", "src/app/deferredCopy.ts",
    "src/WorkbenchCommandCenter.tsx", "src/MissionControl.tsx", "src/MissionDeck.tsx", "src/WorkbenchWorktrees.tsx",
    "src/WorkspaceLifecyclePanel.tsx", "src/WorkbenchRewind.tsx", "src/SideChatPane.tsx", "src/WorkbenchFileEditor.tsx",
    "src/reviewCopy.ts", "src/WorkbenchSafetySettings.tsx", "src/WorkbenchNotificationSettings.tsx",
    "src/WorkbenchOutsideApprovalDock.tsx", "src/WorkbenchHistoryHits.tsx", "src/MarkdownRenderer.tsx",
    "src/transcript/WorkbenchTranscriptViewport.tsx", "src/WorkbenchTerminalPanel.tsx", "src/workbench-dock/DockSurface.tsx",
    "src/keyboard/ShortcutSheet.tsx", "src/keyboard/keymapTools.ts", "src/settings/catalog.ts", "src/settings/themeBuilder.ts",
    "src/settings/pages/AppearancePage.tsx", "src/settings/pages/KeyboardPage.tsx", "src/settings/controls/index.ts", "src/plugins/PluginManager.tsx"];
  const modules = graph.modules.map((id) => path.relative(root, id).split(path.sep).join("/"));
  for (const id of deferred) assert.ok(!modules.includes(id), `${id} is statically reachable from the entry`);
  assert.ok(modules.includes("src/App.tsx") && modules.includes("src/main.tsx"), "module ids are resolved against the repository");
  // Every deferred surface still builds into its own chunk.
  const lazyNames = Object.keys(bundle).filter((name) => name.endsWith(".js"));
  for (const name of ["SettingsPanel", "TokenDrawer", "AppModals", "WorkbenchCommandCenter", "MissionControl", "DockSurface", "ShortcutSheet"]) {
    assert.ok(lazyNames.some((file) => path.basename(file).startsWith(`${name}-`)), `${name} chunk missing`);
  }
});
