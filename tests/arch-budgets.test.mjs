import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { entryGraphs } from "../tools/bundle-budget.mjs";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

export const MAX_APP_TSX_LINES = 1_200;
export const MAX_MAIN_CJS_LINES = 1_500;
export const MAX_ENTRY_BUNDLE_BYTES = 410_000;

function countLines(filePath) {
  const content = fs.readFileSync(filePath, "utf8");
  return content.split(/\r?\n/).length - (content.endsWith("\n") ? 1 : 0);
}

test("src/App.tsx stays decomposed below 1,200 lines", () => {
  const lines = countLines(path.join(root, "src", "App.tsx"));
  assert.ok(
    lines < MAX_APP_TSX_LINES,
    `src/App.tsx has ${lines} lines, exceeding the ${MAX_APP_TSX_LINES}-line architectural budget`,
  );
});

test("electron/main.cjs stays decomposed below 1,500 lines", () => {
  const lines = countLines(path.join(root, "electron", "main.cjs"));
  assert.ok(
    lines < MAX_MAIN_CJS_LINES,
    `electron/main.cjs has ${lines} lines, exceeding the ${MAX_MAIN_CJS_LINES}-line architectural budget`,
  );
});

test("AppModals.tsx uses design-kit button classes without inline primary button style workarounds", () => {
  const modals = fs.readFileSync(path.join(root, "src", "app", "AppModals.tsx"), "utf8");
  assert.doesNotMatch(modals, /PRIMARY_BTN_STYLE|SECONDARY_BTN_STYLE/, "inline button style workaround must not reappear");
});

test("renderer entry static bundle stays strictly under 410,000 bytes", { timeout: 240_000 }, async () => {
  const assetsDir = path.join(root, "dist", "assets");
  const builtEntries = fs.existsSync(assetsDir)
    ? fs.readdirSync(assetsDir).filter((name) => /^index-[^.]+\.js$/.test(name))
    : [];

  if (builtEntries.length > 0) {
    for (const fileName of builtEntries) {
      const code = fs.readFileSync(path.join(assetsDir, fileName), "utf8");
      const bytes = Buffer.byteLength(code.replace(/\n\/\/# sourceMappingURL=\S+\s*$/, ""), "utf8");
      assert.ok(
        bytes < MAX_ENTRY_BUNDLE_BYTES,
        `dist/assets/${fileName} is ${bytes} bytes (${(bytes / 1000).toFixed(2)} kB), exceeding the ${MAX_ENTRY_BUNDLE_BYTES}-byte budget`,
      );
    }
    return;
  }

  const { build } = await import("vite");
  const output = await build({
    root,
    configFile: path.join(root, "vite.config.ts"),
    logLevel: "silent",
    build: { write: false, sourcemap: false, emptyOutDir: false },
  });
  const bundles = (Array.isArray(output) ? output : [output]).flatMap((item) => item.output);
  const bundle = Object.fromEntries(bundles.map((item) => [item.fileName, item]));
  const [graph] = entryGraphs(bundle);
  assert.ok(graph, "the build must emit a renderer entry chunk");
  assert.ok(
    graph.bytes < MAX_ENTRY_BUNDLE_BYTES,
    `entry graph ${graph.bytes} bytes (${(graph.bytes / 1000).toFixed(2)} kB) >= ${MAX_ENTRY_BUNDLE_BYTES} bytes`,
  );
});
