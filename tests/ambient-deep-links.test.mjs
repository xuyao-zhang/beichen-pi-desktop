import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { parseBeichenDeepLink, findDeepLinkInArgv, MAX_DEEP_LINK_LENGTH } = require("../electron/ambient/deep-links.cjs");
const { deepLinkArgument, folderArgument } = require("../electron/app/single-instance.cjs");

test("parses valid beichen:// deep links across session, settings, and plugin routes", () => {
  assert.deepEqual(parseBeichenDeepLink("beichen://session/sess_01-abc.9"), {
    kind: "session",
    sessionId: "sess_01-abc.9",
    raw: "beichen://session/sess_01-abc.9",
  });

  assert.deepEqual(parseBeichenDeepLink("BEICHEN://SETTINGS"), {
    kind: "settings",
    raw: "BEICHEN://SETTINGS",
  });

  assert.deepEqual(parseBeichenDeepLink("beichen://settings/appearance"), {
    kind: "settings",
    tab: "appearance",
    raw: "beichen://settings/appearance",
  });

  assert.deepEqual(parseBeichenDeepLink("beichen://plugin/my-theme-pack"), {
    kind: "plugin",
    pluginId: "my-theme-pack",
    raw: "beichen://plugin/my-theme-pack",
  });
});

test("rejects traversal, control characters, command injection, unknown routes, and malformed URLs", () => {
  const malicious = [
    "",
    null,
    undefined,
    123,
    "http://session/abc",
    "file:///C:/Windows/System32/calc.exe",
    "javascript:alert(1)",
    "beichen://",
    "beichen://exec/calc.exe",
    "beichen://shell/cmd",
    "beichen://session",
    "beichen://session/",
    "beichen://session/..",
    "beichen://session/.",
    "beichen://session/../etc/passwd",
    "beichen://session/abc/def",
    "beichen://session/%2e%2e",
    "beichen://session/%2e%2e%2fsecret",
    "beichen://session/foo%2fbar",
    "beichen://session/foo%5cbar",
    "beichen://session/foo%00bar",
    "beichen://session/foo\nbar",
    "beichen://session/foo\rbar",
    "beichen://session/foo\tbar",
    "beichen://session/foo bar",
    "beichen://session/abc;calc.exe",
    "beichen://session/abc|whoami",
    "beichen://session/abc&dir",
    "beichen://session/$(whoami)",
    "beichen://session/`id`",
    "beichen://user:pass@session/abc",
    "beichen://session:8080/abc",
    "beichen://session/abc?cmd=rm",
    "beichen://session/abc#frag",
    "beichen://settings/not-a-real-tab",
    "beichen://settings/../general",
    "beichen://plugin/UPPERCASE",
    "beichen://plugin/a",
    "beichen://plugin/-bad-start",
    "beichen://session/" + "a".repeat(MAX_DEEP_LINK_LENGTH),
  ];

  for (const input of malicious) {
    assert.equal(parseBeichenDeepLink(input), null, `expected rejection for ${JSON.stringify(input)}`);
  }
});

test("single-instance extracts valid deep links and never treats them as folder arguments", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "beichen-dl-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const argv = ["--flag", "beichen://settings/keyboard"];
  assert.deepEqual(deepLinkArgument(argv), {
    kind: "settings",
    tab: "keyboard",
    raw: "beichen://settings/keyboard",
  });
  assert.deepEqual(findDeepLinkInArgv(argv), {
    kind: "settings",
    tab: "keyboard",
    raw: "beichen://settings/keyboard",
  });
  assert.equal(deepLinkArgument(["beichen://session/../evil"]), undefined);
  assert.equal(folderArgument(["beichen://settings/general"], tmp), undefined);
  assert.equal(folderArgument(["beichen://settings/general", tmp], tmp), fs.realpathSync.native(tmp));
});
