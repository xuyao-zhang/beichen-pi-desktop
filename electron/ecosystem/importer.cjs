"use strict";

const crypto = require("node:crypto");
const { scanEcosystem } = require("./discovery.cjs");
const { ImportError } = require("./source-files.cjs");
const { requireId } = require("./store.cjs");

const PREVIEW_TTL_MS = 15 * 60 * 1000;
const MAX_PREVIEWS = 12;
const MAX_SELECTION = 128;
const MAX_SELECTED_SKILL_BYTES = 32 * 1024 * 1024;

function createEcosystemImporter({ store, home, appData, clock = Date.now }) {
  const previews = new Map();

  return {
    async preview({ owner, projectRoots = [] }) {
      const scan = await scanEcosystem({ home, appData, projectRoots });
      const revision = crypto.randomUUID();
      const now = clock();
      for (const [key, previous] of previews) {
        if (previous.owner === owner || previous.expires <= now) previews.delete(key);
      }
      if (previews.size >= MAX_PREVIEWS) previews.delete(previews.keys().next().value);
      previews.set(revision, { owner, expires: now + PREVIEW_TTL_MS, candidates: scan.candidates });
      return { revision, candidates: [...scan.candidates.values()].map((entry) => entry.item), issues: scan.issues };
    },

    async apply({ owner, projectRoots = [], revision, ids, beforeCommit }) {
      const previous = previews.get(revision);
      if (!previous || previous.owner !== owner || previous.expires <= clock()) throw new ImportError("stale_preview");
      if (!Array.isArray(ids) || ids.length > MAX_SELECTION || !ids.length || new Set(ids).size !== ids.length) {
        throw new ImportError("invalid_selection");
      }
      let selectedSkillBytes = 0;
      for (const id of ids) {
        const expected = previous.candidates.get(requireId(id));
        if (!expected) throw new ImportError("invalid_selection");
        if (expected.item.kind === "skill") selectedSkillBytes += expected.item.bytes;
      }
      if (selectedSkillBytes > MAX_SELECTED_SKILL_BYTES) throw new ImportError("selection_too_large");

      const fresh = await scanEcosystem({ home, appData, projectRoots, captureIds: new Set(ids) });
      const selection = ids.map((id) => {
        const expected = previous.candidates.get(id);
        const current = fresh.candidates.get(id);
        if (!current || current.fingerprint !== expected.fingerprint ||
            JSON.stringify(current.item) !== JSON.stringify(expected.item)) throw new ImportError("stale_source");
        return current;
      });

      if (previews.get(revision) !== previous || previous.expires <= clock()) throw new ImportError("stale_preview");
      beforeCommit?.();
      const imported = store.save(selection);
      previews.delete(revision);
      return { imported };
    },
  };
}

module.exports = { createEcosystemImporter };
