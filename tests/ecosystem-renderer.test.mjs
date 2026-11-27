import assert from "node:assert/strict";
import test from "node:test";
import { canEnableMcp, initialEnvironmentGrants, listedMcpPermissions, selectedImports } from "../src/ecosystemPanelState.ts";

const fingerprint = "a".repeat(64);
const base = {
  item: { enabled: false, transport: "http", endpointOrigin: "https://example.test", environmentVariables: ["KNOWN"], environmentGrants: ["KNOWN", "STALE"] },
  connection: "disconnected", approvedTools: [],
};

test("selective ecosystem import only sends selected candidates from the actual preview", () => {
  const preview = { revision: "bound-preview", candidates: [{ id: "one" }, { id: "two" }, { id: "three" }], issues: [] };
  assert.deepEqual(selectedImports(preview, new Set(["three", "not-from-preview", "one"])), ["one", "three"]);
});

test("the authorize panel uses verifiable origins and exact shaped variable names", () => {
  assert.equal(canEnableMcp(base), true);
  assert.equal(canEnableMcp({ ...base, item: { ...base.item, endpointOrigin: undefined } }), false);
  assert.equal(canEnableMcp({ ...base, item: { enabled: false, transport: "stdio" } }), true);
  assert.deepEqual([...initialEnvironmentGrants(base)], ["KNOWN"]);
});

test("tool approval uses a current definition identity, and disconnected grants only allow revocation", () => {
  const item = { ...base.item, enabled: true };
  const live = { ...base, item, connection: "connected", approvedTools: ["old"], tools: [
    { name: "old", enabled: false, definitionHash: fingerprint }, { name: "new", enabled: false, definitionHash: "b".repeat(64) },
  ] };
  const map = new Map(listedMcpPermissions(live).map((tool) => [tool.name, tool]));
  assert.equal(map.get("old").stale, true);
  assert.equal(map.get("old").enabled, false);
  assert.equal(map.get("old").definitionHash, fingerprint);
  assert.equal(map.get("new").canEnable, true);
  const [offline] = listedMcpPermissions({ ...base, item, approvedTools: ["old"] });
  assert.equal(offline.canEnable, false);
  assert.equal(offline.canRevoke, true);
});
