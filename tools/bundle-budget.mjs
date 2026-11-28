// Entry bundle budget for the renderer.
//
// The window cannot paint until the entry chunk and every chunk it imports statically are parsed and
// evaluated, so the budget covers that whole static import graph (dynamic import() chunks are excluded:
// they load on demand). `npm run build` fails when the graph grows past the budget, and
// tests/entry-bundle-budget.test.mjs proves the check and the real build.

/** Bytes, as Vite reports kB (1 kB = 1000 bytes). */
export const ENTRY_BUDGET_BYTES = 500_000;

// The trailing source-map comment is not code the window evaluates.
const byteLength = (text) => Buffer.byteLength(text.replace(/\n\/\/# sourceMappingURL=\S+\s*$/, ""), "utf8");

/**
 * Sizes the static import graph of every entry chunk in a Rollup/Vite output bundle.
 * @param {Record<string, { type: string, isEntry?: boolean, code?: string, imports?: string[], modules?: Record<string, unknown> }>} bundle
 * @returns {Array<{ entry: string, bytes: number, chunks: string[], modules: string[] }>}
 */
export function entryGraphs(bundle) {
  const chunks = Object.values(bundle).filter((item) => item.type === "chunk");
  const byName = new Map(chunks.map((chunk) => [chunk.fileName, chunk]));
  return chunks.filter((chunk) => chunk.isEntry).map((entry) => {
    const seen = new Set();
    const stack = [entry.fileName];
    while (stack.length) {
      const name = stack.pop();
      if (seen.has(name)) continue;
      const chunk = byName.get(name);
      if (!chunk) continue;
      seen.add(name);
      for (const next of chunk.imports ?? []) stack.push(next);
    }
    const graph = [...seen].map((name) => byName.get(name));
    return {
      entry: entry.fileName,
      bytes: graph.reduce((total, chunk) => total + byteLength(chunk.code ?? ""), 0),
      chunks: [...seen],
      modules: graph.flatMap((chunk) => Object.keys(chunk.modules ?? {})),
    };
  });
}

/** Returns a readable failure for every entry graph over budget (empty when all fit). */
export function budgetFailures(bundle, budget = ENTRY_BUDGET_BYTES) {
  return entryGraphs(bundle).filter((graph) => graph.bytes > budget).map((graph) =>
    `Entry bundle ${graph.entry} with its static imports is ${(graph.bytes / 1000).toFixed(2)} kB, over the ` +
    `${(budget / 1000).toFixed(0)} kB budget. Load non-first-paint UI with React.lazy (see src/app/deferredUi.tsx).`);
}

/**
 * Vite plugin: fails the production build when an entry graph exceeds the budget. It checks the written
 * bundle: Vite fills in the preload lists of dynamic imports after every plugin's generateBundle, which
 * adds a few kB to the entry that an earlier hook would not see.
 */
export function bundleBudget({ budget = ENTRY_BUDGET_BYTES } = {}) {
  return {
    name: "beichen-entry-bundle-budget",
    apply: "build",
    writeBundle(_options, bundle) {
      const failures = budgetFailures(bundle, budget);
      if (failures.length) this.error(failures.join("\n"));
    },
  };
}
