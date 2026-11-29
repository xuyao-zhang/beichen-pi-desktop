import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { contrastRatio } from "../src/settings/preferences.ts";

const repository = path.resolve(import.meta.dirname, "..");
const manifest = JSON.parse(fs.readFileSync(path.join(repository, "resources", "plugins", "beichen-themes-classic", "beichen-plugin.json"), "utf8"));
const SURFACES = ["--wb-canvas", "--wb-sidebar", "--wb-panel", "--wb-raised", "--wb-hover", "--wb-selected"];

test("the classic themes keep every text colour at 4.5:1 on every surface (preferences.ts contrast helper)", () => {
  const themes = manifest.contributes.themes;
  assert.deepEqual(themes.map((theme) => theme.mode).sort(), ["dark", "light"]);
  for (const theme of themes) {
    const token = (name) => theme.tokens[name];
    for (const text of ["--wb-text", "--wb-muted", "--wb-meta"]) {
      for (const surface of SURFACES) {
        const ratio = contrastRatio(token(text), token(surface));
        assert.ok(ratio >= 4.5, `${theme.id}: ${text} on ${surface} = ${ratio.toFixed(2)}`);
      }
    }
    for (const text of ["--wb-link", "--wb-accent-ink"]) {
      for (const surface of ["--wb-canvas", "--wb-raised"]) assert.ok(contrastRatio(token(text), token(surface)) >= 4.5, `${theme.id}: ${text}`);
    }
    assert.ok(contrastRatio(token("--wb-accent-text"), token("--wb-accent")) >= 4.5, `${theme.id}: accent text`);
    assert.ok(contrastRatio(token("--wb-code-text"), token("--wb-code-bg")) >= 4.5, `${theme.id}: code`);
    assert.ok(contrastRatio(token("--wb-inline-code-text"), token("--wb-inline-code-bg")) >= 4.5, `${theme.id}: inline code`);
    for (const name of Object.keys(theme.tokens).filter((key) => key.startsWith("--wb-syn-"))) {
      assert.ok(contrastRatio(token(name), token("--wb-code-bg")) >= 4.5, `${theme.id}: ${name}`);
    }
    for (const surface of ["--wb-canvas", "--wb-raised"]) {
      assert.ok(contrastRatio(token("--wb-strong-border"), token(surface)) >= 3, `${theme.id}: input border on ${surface}`);
    }
  }
});
