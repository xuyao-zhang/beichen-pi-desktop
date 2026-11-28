import assert from "node:assert/strict";
import test from "node:test";
import { sandboxToolsCopy } from "../src/sandboxToolsCopy.ts";

function shape(value) {
  if (typeof value === "function") return "function";
  if (Array.isArray(value)) return value.map(shape);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, shape(item)]).sort());
  return typeof value;
}

test("sandbox tools copy has the same keys in Chinese and English, and the Chinese copy is Chinese", () => {
  assert.deepEqual(shape(sandboxToolsCopy.zh), shape(sandboxToolsCopy.en));
  for (const value of [sandboxToolsCopy.zh.intro, sandboxToolsCopy.zh.consequence["needs-access"], sandboxToolsCopy.zh.adminBody,
    ...Object.values(sandboxToolsCopy.zh.states), ...Object.values(sandboxToolsCopy.zh.modes).flat()]) assert.match(value, /[一-鿿]/);
  for (const locale of ["zh", "en"]) {
    const text = sandboxToolsCopy[locale];
    // Both languages name every credential pattern the policy strips.
    for (const pattern of ["KEY", "SECRET", "TOKEN", "PASSWORD", "PASSWD", "CREDENTIAL", "PRIVATE"]) assert.ok(text.environmentBody.includes(pattern), pattern);
    assert.match(text.inheritedCount(3), /3/);
    assert.match(text.strippedCount(2), /2/);
  }
  assert.match(sandboxToolsCopy.en.consequence["needs-access"], /read and execute .*never write/);
});
