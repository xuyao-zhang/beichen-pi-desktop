import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { artifactText } from "../src/artifactCopy.ts";
import { generativeUiCommand } from "../src/generativeUi.ts";

const require = createRequire(import.meta.url);
const { validatePublication, evaluateInteractive } = require("../electron/artifacts/schema.cjs");
const { ArtifactStore } = require("../electron/artifacts/store.cjs");
const { registerArtifactIpc } = require("../electron/artifacts/ipc.cjs");

const TINY_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=";

async function makeTempWorkspace(t) {
  const temporary = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(temporary, "beichen-genui-studio-"));
  const project = path.join(root, "project");
  const dbPath = path.join(root, "data", "artifacts.sqlite");
  await fs.mkdir(project, { recursive: true });
  t.after(async () => {
    assert.equal(path.dirname(await fs.realpath(root)), temporary);
    await fs.rm(root, { recursive: true, force: true });
  });
  return { root, project, dbPath, scope: { root: project, sessionId: "genui-studio-session" } };
}

test("Tier-1 declarative charts (line, area, scatter) and compound multi-control filters evaluate deterministically", async (t) => {
  const { scope } = await makeTempWorkspace(t);
  const content = {
    controls: [
      { id: "region", label: "Region", kind: "select", initial: "eu", options: ["eu", "us"] },
      { id: "maxMs", label: "Max Latency", kind: "slider", min: 50, max: 400, step: 50, initial: 300 },
      { id: "cached", label: "Cached Only", kind: "toggle", initial: false },
      { id: "search", label: "Route Filter", kind: "search", initial: "", placeholder: "Search route" },
    ],
    datasets: [
      {
        id: "telemetry",
        columns: [
          { id: "route", label: "Route", type: "string" },
          { id: "region", label: "Region", type: "string" },
          { id: "series", label: "Tier", type: "string" },
          { id: "latency", label: "Latency (ms)", type: "number" },
          { id: "throughput", label: "RPS", type: "number" },
          { id: "cached", label: "Cached", type: "boolean" },
        ],
        rows: [
          ["/api/chat", "eu", "edge", 120, 420, true],
          ["/api/chat", "eu", "origin", 260, 210, false],
          ["/api/search", "eu", "edge", 180, 350, false],
          ["/api/search", "us", "edge", 95, 510, true],
          ["/api/render", "eu", "origin", 390, 90, false],
        ],
      },
    ],
    views: [
      {
        id: "grid",
        title: "Telemetry Grid",
        kind: "table",
        datasetId: "telemetry",
        sortable: true,
        filterable: true,
        defaultSort: { columnId: "latency", direction: "desc" },
        filters: [
          { controlId: "region", columnId: "region", op: "eq" },
          { controlId: "maxMs", columnId: "latency", op: "lte" },
          { controlId: "search", columnId: "route", op: "contains" },
        ],
      },
      {
        id: "lineChart",
        title: "Latency Line",
        kind: "line",
        datasetId: "telemetry",
        labelColumn: "route",
        valueColumn: "latency",
        seriesColumn: "series",
        filters: [{ controlId: "region", columnId: "region", op: "eq" }],
      },
      {
        id: "areaChart",
        title: "Throughput Area",
        kind: "area",
        datasetId: "telemetry",
        labelColumn: "route",
        valueColumn: "throughput",
        filter: { controlId: "cached", columnId: "cached", op: "eq" },
      },
      {
        id: "scatterChart",
        title: "Latency vs RPS",
        kind: "scatter",
        datasetId: "telemetry",
        xColumn: "latency",
        yColumn: "throughput",
        labelColumn: "route",
        seriesColumn: "region",
      },
    ],
  };

  const published = await validatePublication(scope, { kind: "interactive", title: "Telemetry Studio", content });
  const parsed = JSON.parse(published.json);

  const baseline = evaluateInteractive(parsed, {});
  assert.equal(baseline.views[0].kind, "table");
  assert.equal(baseline.views[0].rows.length, 3, "eu + latency <= 300 gives 3 rows");
  assert.deepEqual(baseline.views[0].defaultSort, { columnId: "latency", direction: "desc" });

  // Compound search + slider + select narrows grid live.
  const narrowed = evaluateInteractive(parsed, { region: "eu", maxMs: 200, search: "CHAT" });
  assert.equal(narrowed.views[0].rows.length, 1);
  assert.equal(narrowed.views[0].rows[0][0], "/api/chat");
  assert.equal(narrowed.views[0].rows[0][3], 120);

  // Line chart preserves series grouping.
  assert.equal(baseline.views[1].kind, "line");
  assert.equal(baseline.views[1].points.length, 4);
  assert.deepEqual(baseline.views[1].points[0], { label: "/api/chat", value: 120, series: "edge" });

  // Area chart filters on toggle control.
  const cachedOnly = evaluateInteractive(parsed, { cached: true });
  assert.equal(cachedOnly.views[2].kind, "area");
  assert.equal(cachedOnly.views[2].points.length, 2);

  // Scatter chart emits x, y, label, series.
  assert.equal(baseline.views[3].kind, "scatter");
  assert.equal(baseline.views[3].points.length, 5);
  assert.deepEqual(baseline.views[3].points[0], { x: 120, y: 420, label: "/api/chat", series: "eu" });

  // Invalid bindings are rejected cleanly.
  const badScatter = structuredClone(content);
  badScatter.views[3].xColumn = "route";
  await assert.rejects(validatePublication(scope, { kind: "interactive", title: "Bad", content: badScatter }), /scatter binding/);

  const badContains = structuredClone(content);
  badContains.views[0].filters = [{ controlId: "maxMs", columnId: "latency", op: "contains" }];
  await assert.rejects(validatePublication(scope, { kind: "interactive", title: "Bad", content: badContains }), /filter binding/);
});

test("Architecture schema supports Mermaid diagrams and workspace-validated source links", async (t) => {
  const { project, scope } = await makeTempWorkspace(t);
  await fs.mkdir(path.join(project, "src"), { recursive: true });
  await fs.writeFile(path.join(project, "src", "router.ts"), "export const route = () => 1;\n");

  const arch = {
    overview: "System routing topology",
    nodes: [
      { id: "ui", label: "Workbench UI", group: "renderer", source: { path: "src/router.ts", line: 1 } },
      { id: "ipc", label: "IPC Bridge", group: "main" },
    ],
    edges: [{ from: "ui", to: "ipc", label: "invoke" }],
    mermaid: 'flowchart LR\n  ui["Workbench UI"] --> ipc["IPC Bridge"]\n  click ui "src/router.ts:1"\n',
  };

  const published = await validatePublication(scope, { kind: "architecture", title: "Routing", content: arch });
  const parsed = JSON.parse(published.json);
  assert.equal(parsed.nodes[0].source.path, "src/router.ts");
  assert.equal(parsed.nodes[0].group, "renderer");
  assert.match(parsed.mermaid, /flowchart LR/);
});

test("ZoomableGraph helpers extract Mermaid click file links and dispatch beichen:open-file-reference", async () => {
  const { extractMermaidNodeFiles, dispatchOpenFileReference, clampZoom } = await import("../src/artifacts/studioHelpers.ts");

  const map = extractMermaidNodeFiles(
    'flowchart TD\n  a["src/app.ts"] --> b["Bridge"]\n  click b "electron/artifacts/ipc.cjs:42"\n',
    [{ id: "a", label: "App", source: { path: "src/app.ts", line: 7 } }],
  );
  assert.deepEqual(map.get("a"), { path: "src/app.ts", line: 7 });
  assert.deepEqual(map.get("b"), { path: "electron/artifacts/ipc.cjs", line: 42 });

  assert.equal(clampZoom(0.1), 0.45);
  assert.equal(clampZoom(5), 2.4);
  assert.equal(clampZoom(1.25), 1.25);

  // Verify CustomEvent dispatch with a lightweight global window stub.
  const prevWindow = globalThis.window;
  const dispatched = [];
  globalThis.window = {
    dispatchEvent(event) {
      dispatched.push(event);
      event.preventDefault();
      return false;
    },
  };
  try {
    let fallbackCalled = false;
    const prevented = dispatchOpenFileReference({ path: "src/router.ts", line: 12 }, () => { fallbackCalled = true; });
    assert.equal(prevented, true);
    assert.equal(fallbackCalled, false);
    assert.equal(dispatched.length, 1);
    assert.equal(dispatched[0].type, "beichen:open-file-reference");
    assert.deepEqual(dispatched[0].detail, { raw: "src/router.ts:12", path: "src/router.ts", line: 12 });
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  }
});

test("SortableDataGrid helpers sort numeric/string/boolean columns and filter rows cleanly", async () => {
  const { sortGridRows, filterGridRows } = await import("../src/artifacts/studioHelpers.ts");
  const columns = [
    { id: "name", label: "Name", type: "string" },
    { id: "ms", label: "Latency", type: "number" },
    { id: "ok", label: "OK", type: "boolean" },
  ];
  const rows = [
    ["beta", 240, false],
    ["alpha", 90, true],
    ["gamma", 150, true],
  ];

  const byMsAsc = sortGridRows(rows, columns, { columnId: "ms", direction: "asc" });
  assert.deepEqual(byMsAsc.map((r) => r[0]), ["alpha", "gamma", "beta"]);

  const byNameDesc = sortGridRows(rows, columns, { columnId: "name", direction: "desc" });
  assert.deepEqual(byNameDesc.map((r) => r[0]), ["gamma", "beta", "alpha"]);

  const filtered = filterGridRows(rows, "GAM");
  assert.deepEqual(filtered, [["gamma", 150, true]]);
});

test("workbench:artifact-capture-verification persists screenshot/DOM replay artifacts and validates safety", async (t) => {
  const { dbPath, scope } = await makeTempWorkspace(t);
  const handlers = new Map();
  let notified = 0;
  const record = { config: { surface: "codex", routeTier: "full" } };
  const dispose = registerArtifactIpc({
    ipcMain: {
      handle: (channel, handler) => handlers.set(channel, handler),
      removeHandler: (channel) => handlers.delete(channel),
    },
    recordForEvent: () => record,
    scopeForRecord: async () => scope,
    createStore: () => new ArtifactStore({ databasePath: dbPath }),
    notify: () => { notified += 1; },
  });
  t.after(dispose);

  const capture = handlers.get("workbench:artifact-capture-verification");
  assert.equal(typeof capture, "function");

  const saved = await capture({}, {
    title: "Checkout flow verified",
    pngDataUrl: TINY_PNG_DATA_URL,
    domSummary: "<main>Order #42 confirmed</main>",
    url: "http://127.0.0.1:4173/checkout",
    checks: [
      { name: "Summary visible", passed: true, detail: "Found Order #42" },
      { name: "No console errors", passed: true },
    ],
  });
  assert.equal(saved.kind, "verification");
  assert.equal(saved.revision, 1);
  assert.equal(saved.content.url, "http://127.0.0.1:4173/checkout");
  assert.equal(saved.content.steps.length, 1);
  assert.equal(saved.content.steps[0].screenshotDataUrl, TINY_PNG_DATA_URL);
  assert.equal(saved.content.steps[0].assertions.length, 2);
  assert.equal(saved.content.checks.length, 2);
  assert.equal(notified, 1);

  // Reading back via IPC returns the persisted replay steps.
  const loaded = await handlers.get("workbench:artifact-read")({}, { id: saved.id });
  assert.equal(loaded.content.steps[0].domSummary, "<main>Order #42 confirmed</main>");

  // Dangerous URLs and non-image data URLs are rejected.
  await assert.rejects(
    capture({}, { title: "Bad URL", domSummary: "x", url: "javascript:alert(1)" }),
    /Invalid artifact/,
  );
  await assert.rejects(
    capture({}, { title: "Bad image", domSummary: "x", pngDataUrl: "data:text/html;base64,PGI+eDwvYj4=" }),
    /Invalid artifact/,
  );
  await dispose();
});

test("GenUI Studio copy is native zh/en with complete key parity and /generative_ui mentions upgraded views", () => {
  const en = artifactText("en");
  const zh = artifactText("zh");
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort());
  for (const [key, value] of Object.entries(en)) {
    assert.ok(value.trim().length > 0, `en.${key} non-empty`);
    assert.equal(/[\u4e00-\u9fff]/.test(value), false, `en.${key} has no CJK characters`);
  }
  const cmd = generativeUiCommand("/generative_ui inspect request latency");
  assert.equal(cmd.kind, "prompt");
  assert.match(cmd.text, /line, area, scatter/);
  assert.match(cmd.text, /no code, HTML or script runs/);
});
