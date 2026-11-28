import assert from "node:assert/strict";
import test from "node:test";
import { createElement, lazy, Suspense } from "react";
import { renderToString } from "react-dom/server";
import { eagerLazy } from "../src/app/eagerLazy.ts";

const Panel = ({ label }) => createElement("p", null, `panel ${label}`);
const inSuspense = (component) => renderToString(createElement(Suspense, { fallback: createElement("i", null, "Opening…") },
  createElement(component, { label: "ready" })));

test("an eagerly loaded component renders without its fallback once the chunk has loaded", async () => {
  let loads = 0;
  const Eager = eagerLazy(() => { loads++; return Promise.resolve(Panel); });
  assert.equal(loads, 1, "the chunk starts loading at once, not on first render");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(inSuspense(Eager), "<!--$--><p>panel ready</p><!--/$-->", "rendered content, no fallback");
  // A plain React.lazy over the same resolved module still shows the fallback on its first render.
  const Plain = lazy(() => Promise.resolve({ default: Panel }));
  assert.match(inSuspense(Plain), /Opening…/);
  assert.equal(loads, 1);
});

test("before the chunk arrives the fallback shows, and a failed load is not an unhandled rejection", async () => {
  let release;
  const Slow = eagerLazy(() => new Promise((resolve) => { release = resolve; }));
  assert.match(inSuspense(Slow), /Opening…/);
  release(Panel);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(inSuspense(Slow), "<!--$--><p>panel ready</p><!--/$-->");
  const unhandled = [];
  const listener = (reason) => unhandled.push(reason);
  process.on("unhandledRejection", listener);
  eagerLazy(() => Promise.reject(new Error("chunk failed")));
  await new Promise((resolve) => setTimeout(resolve, 10));
  process.off("unhandledRejection", listener);
  assert.deepEqual(unhandled, []);
});
