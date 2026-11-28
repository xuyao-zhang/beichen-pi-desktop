import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { bundleBudget } from "./tools/bundle-budget.mjs";

export default defineConfig({
  // bundleBudget fails the build when the entry chunk and its static imports exceed 500 kB.
  plugins: [react(), bundleBudget()],
  base: "./",
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: true,
  },
});
