import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import {
  buildSandboxedSrcdoc,
  CANVAS_BRIDGE_CHANNEL,
  CANVAS_CSP,
  createCanvasNonce,
  isValidCssTokenName,
  isValidCssTokenValue,
  SANDBOX_ATTR,
  sanitizeThemeTokens,
  stripDangerousHeadTags,
  validateIncomingCanvasMessage,
} from "../src/artifacts/canvasSecurity.ts";

const require = createRequire(import.meta.url);
const { ArtifactStore } = require("../electron/artifacts/store.cjs");
const { registerArtifactIpc } = require("../electron/artifacts/ipc.cjs");
const { createCanvasProtocolRegistry } = require("../electron/artifacts/canvas-bridge.cjs");

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test("CRITICAL SECURITY RED LINE: iframe sandbox is strictly allow-scripts ONLY and CSP is default-src none", async () => {
  assert.equal(SANDBOX_ATTR, "allow-scripts");
  for (const forbidden of [
    "allow-same-origin",
    "allow-top-navigation",
    "allow-popups",
    "allow-forms",
    "allow-modals",
    "allow-downloads",
    "allow-pointer-lock",
  ]) {
    assert.equal(SANDBOX_ATTR.includes(forbidden), false, `SANDBOX_ATTR must never include ${forbidden}`);
  }

  assert.equal(
    CANVAS_CSP,
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:;",
  );

  // Static audit on SandboxedCanvas.tsx to prevent regression.
  const canvasTsx = await fs.readFile(path.join(repoRoot, "src/artifacts/SandboxedCanvas.tsx"), "utf8");
  assert.match(canvasTsx, /sandbox=\{SANDBOX_ATTR\}/);
  assert.equal(/allow-same-origin/.test(canvasTsx), false, "SandboxedCanvas.tsx must never reference allow-same-origin");
  assert.equal(/allow-top-navigation/.test(canvasTsx), false, "SandboxedCanvas.tsx must never reference allow-top-navigation");
  assert.equal(/allow-popups/.test(canvasTsx), false, "SandboxedCanvas.tsx must never reference allow-popups");
  assert.equal(/allow-forms/.test(canvasTsx), false, "SandboxedCanvas.tsx must never reference allow-forms");
});

test("CSS theme token validator rejects all CSS injection payloads and accepts valid --wb-* tokens", () => {
  const clean = sanitizeThemeTokens({
    "--wb-panel": "#17171c",
    "--wb-text": "rgb(237, 237, 242)",
    "--wb-accent": "color-mix(in srgb, #c97a4b 80%, #ffffff)",
    "--wb-size": "13px",
    "--wb-font-ui": '"Inter", system-ui, -apple-system, sans-serif',
    // Injection attempts:
    "--wb-border": "red; } body { background: url(https://evil.invalid/leak); }",
    "--wb-bg": "expression(alert(1))",
    "--wb-canvas": "</style><script>alert(1)</script>",
    "--wb-meta": "@import url('https://evil.invalid/a.css')",
    "--wb-good": "javascript:alert(1)",
    "--wb-wait": "#fff\nbody{color:red}",
    "--evil-token": "#111",
    "background": "#000",
  });

  assert.deepEqual(clean, {
    "--wb-panel": "#17171c",
    "--wb-text": "rgb(237, 237, 242)",
    "--wb-accent": "color-mix(in srgb, #c97a4b 80%, #ffffff)",
    "--wb-size": "13px",
    "--wb-font-ui": '"Inter", system-ui, -apple-system, sans-serif',
  });
  assert.equal(isValidCssTokenName("--wb-accent"), true);
  assert.equal(isValidCssTokenName("--other-accent"), false);
  assert.equal(isValidCssTokenValue("--wb-accent", "url(https://x.test)"), false);
});

test("buildSandboxedSrcdoc strips hostile CSP/base/refresh tags and injects Beichen CSP + theme + nonce bridge", () => {
  const nonce = createCanvasNonce();
  assert.match(nonce, /^[0-9a-f]{32}$/);

  const hostile = [
    "<!doctype html><html><head>",
    '<meta http-equiv="Content-Security-Policy" content="default-src *">',
    '<meta http-equiv="refresh" content="0;url=https://evil.invalid">',
    '<base href="https://evil.invalid/">',
    "</head><body><button>Hi</button></body></html>",
  ].join("\n");

  const stripped = stripDangerousHeadTags(hostile);
  assert.equal(/default-src \*/.test(stripped), false);
  assert.equal(/evil\.invalid/.test(stripped), false);

  const srcdoc = buildSandboxedSrcdoc({
    html: hostile,
    canvasId: "art-1:r1:m0",
    nonce,
    themeTokens: {
      "--wb-accent": "#c97a4b",
      "--wb-bad": "red; } script { display: block; }",
    },
  });

  assert.ok(srcdoc.includes(`<meta http-equiv="Content-Security-Policy" content="${CANVAS_CSP}">`));
  assert.equal(/default-src \*/.test(srcdoc), false);
  assert.equal(/<base\b/i.test(srcdoc), false);
  assert.ok(srcdoc.includes("--wb-accent: #c97a4b;"));
  assert.equal(srcdoc.includes("--wb-bad"), false);
  assert.ok(srcdoc.includes(nonce));
});

test("postMessage bridge strictly validates source, opaque null origin, nonce, action whitelist, size, and prototype keys", () => {
  const iframeWindow = { id: "iframe-win" };
  const otherWindow = { id: "other-win" };
  const expected = {
    source: iframeWindow,
    canvasId: "canvas-1",
    nonce: "0123456789abcdef0123456789abcdef",
    allowedActions: ["apply-filter", "select-node"],
  };

  // Valid action passes.
  const ok = validateIncomingCanvasMessage(
    {
      source: iframeWindow,
      origin: "null",
      data: {
        channel: CANVAS_BRIDGE_CHANNEL,
        canvasId: expected.canvasId,
        nonce: expected.nonce,
        type: "action",
        actionId: "apply-filter",
        payload: { threshold: 250, nested: { ok: true } },
      },
    },
    expected,
  );
  assert.deepEqual(ok, { kind: "action", actionId: "apply-filter", payload: { threshold: 250, nested: { ok: true } } });

  // Wrong source rejected.
  assert.equal(
    validateIncomingCanvasMessage(
      { source: otherWindow, origin: "null", data: { channel: CANVAS_BRIDGE_CHANNEL, canvasId: expected.canvasId, nonce: expected.nonce, type: "ready" } },
      expected,
    ),
    null,
  );

  // Non-null origin rejected (must be opaque sandbox origin).
  for (const origin of ["http://localhost:5173", "file://", "https://evil.invalid", ""]) {
    assert.equal(
      validateIncomingCanvasMessage(
        { source: iframeWindow, origin, data: { channel: CANVAS_BRIDGE_CHANNEL, canvasId: expected.canvasId, nonce: expected.nonce, type: "ready" } },
        expected,
      ),
      null,
      `origin ${origin} must be rejected`,
    );
  }

  // Wrong nonce rejected.
  assert.equal(
    validateIncomingCanvasMessage(
      { source: iframeWindow, origin: "null", data: { channel: CANVAS_BRIDGE_CHANNEL, canvasId: expected.canvasId, nonce: "wrong", type: "ready" } },
      expected,
    ),
    null,
  );

  // Disallowed action rejected.
  assert.equal(
    validateIncomingCanvasMessage(
      {
        source: iframeWindow,
        origin: "null",
        data: { channel: CANVAS_BRIDGE_CHANNEL, canvasId: expected.canvasId, nonce: expected.nonce, type: "action", actionId: "exec-shell", payload: {} },
      },
      expected,
    ),
    null,
  );

  // Oversized payload (> 16 KB) rejected.
  assert.equal(
    validateIncomingCanvasMessage(
      {
        source: iframeWindow,
        origin: "null",
        data: {
          channel: CANVAS_BRIDGE_CHANNEL,
          canvasId: expected.canvasId,
          nonce: expected.nonce,
          type: "action",
          actionId: "apply-filter",
          payload: { blob: "x".repeat(20_000) },
        },
      },
      expected,
    ),
    null,
  );

  // Prototype-pollution keys rejected.
  const polluted = JSON.parse('{"__proto__":{"polluted":true}}');
  assert.equal(
    validateIncomingCanvasMessage(
      {
        source: iframeWindow,
        origin: "null",
        data: {
          channel: CANVAS_BRIDGE_CHANNEL,
          canvasId: expected.canvasId,
          nonce: expected.nonce,
          type: "action",
          actionId: "apply-filter",
          payload: polluted,
        },
      },
      expected,
    ),
    null,
  );

  // Resize clamps height to [200, 900].
  assert.deepEqual(
    validateIncomingCanvasMessage(
      { source: iframeWindow, origin: "null", data: { channel: CANVAS_BRIDGE_CHANNEL, canvasId: expected.canvasId, nonce: expected.nonce, type: "resize", height: 9999 } },
      expected,
    ),
    { kind: "resize", height: 900 },
  );
  assert.deepEqual(
    validateIncomingCanvasMessage(
      { source: iframeWindow, origin: "null", data: { channel: CANVAS_BRIDGE_CHANNEL, canvasId: expected.canvasId, nonce: expected.nonce, type: "resize", height: 40 } },
      expected,
    ),
    { kind: "resize", height: 200 },
  );
});

test("Canvas action IPC and MCP ui:// resource IPC enforce scope, allowlists, URI validation, and workspace containment", async (t) => {
  const temporary = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(temporary, "beichen-canvas-sec-"));
  const project = path.join(root, "project");
  const outside = path.join(root, "outside");
  const dbPath = path.join(root, "data", "artifacts.sqlite");
  await Promise.all([fs.mkdir(project, { recursive: true }), fs.mkdir(outside, { recursive: true })]);
  t.after(async () => {
    assert.equal(path.dirname(await fs.realpath(root)), temporary);
    await fs.rm(root, { recursive: true, force: true });
  });

  // Create a workspace-contained MCP UI resource and an outside symlink trap.
  const mcpDir = path.join(project, ".beichen", "mcp-ui", "demo-server");
  await fs.mkdir(mcpDir, { recursive: true });
  await fs.writeFile(path.join(mcpDir, "panel.html"), "<div>Safe MCP UI</div>", "utf8");
  await fs.writeFile(path.join(outside, "secret.html"), "<div>Secret</div>", "utf8");
  await fs.symlink(outside, path.join(mcpDir, "escape"), process.platform === "win32" ? "junction" : "dir");

  const scope = { root: project, sessionId: "canvas-sec-session" };
  const store = new ArtifactStore({ databasePath: dbPath });
  const canvasArtifact = await store.publish(scope, {
    kind: "canvas",
    title: "Sandboxed Prototype",
    content: {
      overview: "Interactive prototype",
      html: "<div>Prototype</div>",
      allowedActions: ["ping"],
    },
  });
  store.close();

  const handlers = new Map();
  const record = { config: { surface: "codex", routeTier: "full" } };
  const dispose = registerArtifactIpc({
    ipcMain: {
      handle: (channel, handler) => handlers.set(channel, handler),
      removeHandler: (channel) => handlers.delete(channel),
    },
    recordForEvent: () => record,
    scopeForRecord: async () => scope,
    createStore: () => new ArtifactStore({ databasePath: dbPath }),
  });
  t.after(dispose);

  const sendAction = handlers.get("workbench:artifact-canvas-action");
  const readMcpUi = handlers.get("workbench:artifact-mcp-ui");

  // Allowed canvas action succeeds.
  const ok = await sendAction({}, { artifactId: canvasArtifact.id, revision: 1, actionId: "ping", payload: { step: 1 } });
  assert.deepEqual(ok, { ok: true, delivered: true });

  // Disallowed action rejected.
  const denied = await sendAction({}, { artifactId: canvasArtifact.id, revision: 1, actionId: "shell-exec", payload: {} });
  assert.equal(denied.ok, false);
  assert.match(denied.error, /not in allowedActions/);

  // Oversized payload rejected.
  const huge = await sendAction({}, { artifactId: canvasArtifact.id, revision: 1, actionId: "ping", payload: { x: "a".repeat(20_000) } });
  assert.equal(huge.ok, false);
  assert.match(huge.error, /16 KB/);

  // Workspace-contained MCP ui:// loads cleanly.
  const res = await readMcpUi({}, { serverId: "demo-server", uri: "ui://demo-server/panel.html" });
  assert.equal(res.mimeType, "text/html");
  assert.equal(res.text, "<div>Safe MCP UI</div>");

  // Built-in MCP ui:// loads offline.
  const builtin = await readMcpUi({}, { serverId: "beichen-studio", uri: "ui://beichen-studio/inspector" });
  assert.equal(builtin.mimeType, "text/html");
  assert.match(builtin.text, /MCP UI Resource Ready/);

  // Non-ui:// scheme, traversal, and symlink escape MUST fail closed.
  await assert.rejects(readMcpUi({}, { serverId: "demo-server", uri: "https://evil.invalid/x.html" }), /Invalid MCP ui:\/\//);
  await assert.rejects(readMcpUi({}, { serverId: "demo-server", uri: "ui://demo-server/../outside/secret.html" }), /Invalid MCP ui:\/\//);
  await assert.rejects(readMcpUi({}, { serverId: "demo-server", uri: "ui://demo-server/escape/secret.html" }), /Unsafe/);
  await dispose();
});

test("beichen-canvas protocol registry serves hardened CSP headers, strips hostile tags, and rejects bad tokens", async () => {
  const registry = createCanvasProtocolRegistry();
  const nonce = createCanvasNonce();
  registry.cacheArtifact({
    id: "art-1",
    revision: 1,
    kind: "canvas",
    content: { html: '<meta http-equiv="Content-Security-Policy" content="default-src *"><base href="https://evil.invalid/"><div>Safe</div>' },
  });
  const theme = Buffer.from(JSON.stringify({
    "--wb-accent": "#c97a4b",
    "--wb-bad": "red; } body { background: url(https://evil.invalid); }",
  })).toString("base64url");

  const okResp = registry.handleRequest({
    method: "GET",
    url: `beichen-canvas://render/artifact/art-1/1?cid=art-1:r1:m0&nonce=${nonce}&theme=${theme}`,
  });
  assert.equal(okResp.status, 200);
  assert.equal(okResp.headers.get("content-security-policy"), CANVAS_CSP);
  assert.equal(okResp.headers.get("x-content-type-options"), "nosniff");
  const body = await okResp.text();
  assert.ok(body.includes(CANVAS_CSP));
  assert.ok(body.includes("--wb-accent: #c97a4b;"));
  assert.equal(body.includes("--wb-bad"), false);
  assert.equal(/default-src \*/.test(body), false);
  assert.equal(/<base\b/i.test(body), false);

  // Invalid nonce -> 400; uncached artifact -> 404; non-GET -> 405.
  assert.equal(registry.handleRequest({ method: "GET", url: "beichen-canvas://render/artifact/art-1/1?cid=art-1&nonce=bad" }).status, 400);
  assert.equal(registry.handleRequest({ method: "GET", url: `beichen-canvas://render/artifact/unknown/1?cid=art-1&nonce=${nonce}` }).status, 404);
  assert.equal(registry.handleRequest({ method: "POST", url: `beichen-canvas://render/artifact/art-1/1?cid=art-1&nonce=${nonce}` }).status, 405);
});
