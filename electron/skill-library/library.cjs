"use strict";

const { samePath } = require("../ecosystem/source-files.cjs");
const { createSkillStore } = require("./store.cjs");
const { projectScope, discoverProject, captureProject, projectRole } = require("./project.cjs");
const { issue, exactFields, snapshot, manifest, isRoleResource, resourcePath, exactText, exportPack, importPack, MAX_PACK, MAX_SKILLS,
  MAX_RESOURCE_TEXT } = require("./format.cjs");

const HEX = /^[a-f0-9]{64}$/;
const METADATA_BYTES = 4096;

function selection(input) {
  const { id, version } = exactFields(input, ["id", "version"]);
  if (typeof id !== "string" || typeof version !== "string" || !HEX.test(id) || !HEX.test(version)) throw issue("request_invalid");
  return { id, version };
}

function eligibleImport(item, scope) {
  return item?.kind === "skill" && (!item.projectRoot || samePath(item.projectRoot, scope.root));
}

async function requireCurrentProject(scope) {
  if ((await projectScope(scope)).key !== scope.key) throw issue("scope_unavailable");
}

async function packedRole(source) {
  const text = (file) => Buffer.from(file.data, "base64");
  const { body } = await manifest(text(source.files.find(({ path }) => path === "SKILL.md")), source.name);
  const resources = new Map(source.files.filter(({ path, data }) => isRoleResource(path) && data.length <= Math.ceil(MAX_RESOURCE_TEXT / 3) * 4)
    .map((entry) => [entry.path, entry]));
  return { body, resources: [...resources.keys()], async readResource(relative) {
    const file = resources.get(resourcePath(relative));
    if (!file) throw issue("resource_unavailable");
    const bytes = text(file);
    if (bytes.length > MAX_RESOURCE_TEXT) throw issue("resource_unavailable");
    return exactText(bytes);
  } };
}

function createSkillLibrary({ stateDir, getEcosystemStore = () => undefined }) {
  const store = createSkillStore(stateDir);

  async function sources(scope, policy = store.policy(scope)) {
    return policy.enabled ? discoverProject(scope) : { items: [], problems: [] };
  }

  async function view(input) {
    const scope = await projectScope(input);
    const policy = store.policy(scope);
    const found = await sources(scope, policy);
    if (store.policy(scope).revision !== policy.revision) throw issue("policy_changed");
    const winners = new Map();
    const skills = [...found.items.map((entry) => entry.public), ...store.list(scope)].map((item) => {
      const prior = winners.get(item.name);
      if (prior) return { ...item, effective: false, shadowedBy: prior };
      winners.set(item.name, item.id);
      return { ...item, effective: true };
    });
    const imports = (getEcosystemStore()?.list() ?? []).filter((entry) => eligibleImport(entry, scope)).slice(0, 96)
      .map(({ id, title, revision, source, vendor }) => ({ id, title, revision, source, vendor }));
    return { policy, skills, imports, issues: found.problems };
  }

  async function review(scope, items) {
    const expected = items.map(selection);
    if (new Set(expected.map(({ id }) => id)).size !== items.length) throw issue("request_invalid");
    const policy = store.policy(scope);
    const saved = new Map(store.list(scope).map((entry) => [entry.id, entry]));
    const catalog = expected.some(({ id }) => !saved.has(id)) ? await sources(scope, policy) : { items: [] };
    const current = new Map(catalog.items.map((entry) => [entry.public.id, entry]));
    const exact = expected.map(({ id, version }) => {
      const candidate = current.get(id);
      const item = candidate?.public ?? saved.get(id);
      if (item?.version !== version) throw issue("selection_stale");
      return { item, candidate };
    });
    function assertEnabled() {
      if (exact.some(({ candidate }) => candidate) && store.policy(scope).revision !== policy.revision) throw issue("policy_changed");
    }
    assertEnabled();
    return { exact, assertEnabled };
  }

  return {
    view,
    async setProjectEnabled(input, update, beforeCommit) {
      const scope = await projectScope(input);
      exactFields(update, ["enabled", "revision"]);
      await beforeCommit?.();
      return store.changePolicy(scope, update);
    },
    async adopt(input, update, beforeCommit) {
      const scope = await projectScope(input);
      const { id, revision } = exactFields(update, ["id", "revision"]);
      if (typeof id !== "string" || !HEX.test(id) || !Number.isSafeInteger(revision)) throw issue("request_invalid");
      const ecosystem = getEcosystemStore();
      const listed = ecosystem?.item(id);
      if (!eligibleImport(listed, scope) || listed.revision !== revision) throw issue("selection_stale");
      const { item, payload } = ecosystem.readItem(id, "skill");
      if (!eligibleImport(item, scope) || item.revision !== revision) throw issue("selection_stale");
      const chosen = await snapshot(payload?.name, payload?.files);
      await beforeCommit?.();
      if (ecosystem.item(id)?.revision !== revision) throw issue("selection_stale");
      return store.save(scope, [chosen], "snapshot")[0];
    },
    async metadata(input) {
      const catalog = await view(input);
      const entries = [];
      let remaining = METADATA_BYTES;
      for (const skill of catalog.skills) {
        if (!skill.effective || !skill.modelVisible) continue;
        const entry = { name: skill.name, description: skill.description };
        const size = Buffer.byteLength(JSON.stringify(entry)) + 2;
        if (size > remaining) break;
        remaining -= size;
        entries.push(entry);
      }
      return entries;
    },
    async open(input, choice) {
      const scope = await projectScope(input);
      const { exact: [{ item, candidate }], assertEnabled } = await review(scope, [choice]);
      if (!item.userInvocable) throw issue("invocation_unavailable");
      const role = candidate ? await projectRole(candidate) : await packedRole(await store.materialize(scope, item));
      const assertAuthorized = async () => {
        await requireCurrentProject(scope);
        assertEnabled();
        await role.assertSource?.();
        assertEnabled();
      };
      await assertAuthorized();
      return Object.freeze({ skill: { ...item }, body: role.body, resources: Object.freeze(role.resources), assertAuthorized,
        async readResource(relative) {
          await assertAuthorized();
          const text = await role.readResource(relative);
          await assertAuthorized();
          return text;
        },
      });
    },
    async export(input, choices) {
      const scope = await projectScope(input);
      if (!Array.isArray(choices) || !choices.length || choices.length > MAX_SKILLS) throw issue("request_invalid");
      const { exact, assertEnabled } = await review(scope, choices);
      const selected = [];
      let size = 0;
      for (const { item, candidate } of exact) {
        const skill = candidate ? await captureProject(candidate) : await store.materialize(scope, item);
        size += skill.bytes;
        if (size > MAX_PACK) throw issue("pack_limit");
        selected.push(skill);
      }
      await requireCurrentProject(scope);
      assertEnabled();
      return exportPack(selected);
    },
    async previewPack(bytes) {
      return (await importPack(bytes)).map(({ metadata, version, bytes, files }) =>
        ({ ...metadata, version, bytes, fileCount: files.length }));
    },
    async import(input, bytes, beforeCommit) {
      const scope = await projectScope(input);
      const chosen = await importPack(bytes);
      await beforeCommit?.();
      return store.save(scope, chosen, "pack");
    },
  };
}

module.exports = { createSkillLibrary };
