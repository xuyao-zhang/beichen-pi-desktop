"use strict";

const { randomUUID } = require("node:crypto");
const path = require("node:path");
const { pathKey } = require("../workspace/workspace-paths.cjs");
const { modelSelection, matchesSelection } = require("../side-chat/snapshot.cjs");
const { issue, exactFields } = require("./format.cjs");
const { projectScope, diagnostic } = require("./project.cjs");
const { PACK_SUFFIX, readPackFile, writePackFile } = require("./pack-files.cjs");

const PREFIX = "skills:";
const SESSION = /^[a-zA-Z0-9_-]{1,128}$/;
const MAX_PREVIEW_BYTES = 48 * 1024 * 1024;
const PREVIEW_MS = 10 * 60_000;

function registerSkillLibraryIpc({ ipcMain, recordForEvent, scopeForRecord, canAccess, getLibrary, openPackDialog, savePackDialog,
  openRoleTransport, readNativeState }) {
  if (![recordForEvent, scopeForRecord, canAccess, getLibrary].every((value) => typeof value === "function")) throw issue("authority_required");
  const previews = new Map();
  const roles = new Map();
  const generations = new WeakMap();
  const pending = new Set();
  let disposed = false;
  const runAvailable = [openRoleTransport, readNativeState].every((value) => typeof value === "function");
  const sharingAvailable = [openPackDialog, savePackDialog].every((value) => typeof value === "function");

  async function scope(record) {
    if (disposed || !canAccess(record)) throw issue("scope_unavailable");
    const input = await scopeForRecord(record);
    if (!SESSION.test(input?.sessionId ?? "") || !Number.isSafeInteger(input?.generation) || input.generation < 0) throw issue("scope_unavailable");
    const project = await projectScope(input);
    if (disposed || !canAccess(record)) throw issue("scope_unavailable");
    return { ...project, sessionId: input.sessionId, generation: input.generation };
  }

  function same(left, right) {
    return left.key === right.key && pathKey(left.cwd) === pathKey(right.cwd) && left.sessionId === right.sessionId && left.generation === right.generation;
  }

  function prune(record) {
    const now = Date.now();
    for (const [owner, preview] of previews) if (owner === record || preview.expiresAt <= now) previews.delete(owner);
  }

  function generation(record) { return generations.get(record) ?? 0; }

  function cancelRole(record) {
    if (!record || typeof record !== "object") return false;
    generations.set(record, generation(record) + 1);
    const controller = roles.get(record);
    controller?.abort();
    return Boolean(controller);
  }

  function cancelRecord(record) {
    prune(record);
    cancelRole(record);
  }

  const routes = {
    async view(_record, selected, input, current) {
      if (input !== undefined) throw issue("request_invalid");
      const view = await getLibrary().view(selected);
      await current();
      return { ...view, runAvailable, sharingAvailable };
    },
    "set-project": (_record, selected, input, current) => getLibrary().setProjectEnabled(selected, input, current),
    adopt: (_record, selected, input, current) => getLibrary().adopt(selected, input, current),
    async open(_record, selected, input, current) {
      const item = await getLibrary().open(selected, input);
      await current();
      return { skill: item.skill, body: item.body, resources: item.resources };
    },
    async "preview-import"(record, selected, input, current) {
      if (input !== undefined || !sharingAvailable) throw issue("pack_unavailable");
      const file = await openPackDialog(record, PACK_SUFFIX);
      await current();
      if (!file) return undefined;
      const bytes = await readPackFile(file);
      const skills = await getLibrary().previewPack(bytes);
      await current();
      prune(record);
      const retained = [...previews.values()].reduce((sum, previous) => sum + previous.bytes.length, 0);
      if (retained + bytes.length > MAX_PREVIEW_BYTES || previews.size >= 8) throw issue("pack_preview_limit");
      const token = randomUUID();
      previews.set(record, { token, bytes, scope: selected, expiresAt: Date.now() + PREVIEW_MS });
      return { token, filename: path.basename(file), skills };
    },
    async import(record, selected, input, current) {
      const { token } = exactFields(input, ["token"]);
      const preview = previews.get(record);
      if (!preview || preview.token !== token || preview.expiresAt <= Date.now() || !same(selected, preview.scope)) throw issue("pack_preview_stale");
      const applied = await getLibrary().import(selected, preview.bytes, async () => {
        await current();
        if (previews.get(record) !== preview || preview.expiresAt <= Date.now()) throw issue("pack_preview_stale");
        previews.delete(record);
      });
      return applied;
    },
    "cancel-import"(record, _selected, input) {
      const { token } = exactFields(input, ["token"]);
      if (previews.get(record)?.token !== token) return false;
      return previews.delete(record);
    },
    async export(record, selected, input, current) {
      if (!sharingAvailable) throw issue("pack_unavailable");
      const { choices } = exactFields(input, ["choices"]);
      const bytes = await getLibrary().export(selected, choices);
      await current();
      const file = await savePackDialog(record, PACK_SUFFIX);
      await current();
      if (!file) return undefined;
      await writePackFile(file, bytes, current);
      return { filename: path.basename(file), bytes: bytes.length };
    },
    async run(record, selected, input, current) {
      if (!runAvailable || roles.has(record)) throw issue("role_unavailable");
      const { id, version, question } = exactFields(input, ["id", "version", "question"]);
      if (typeof question !== "string" || !question.isWellFormed() || !question.trim() ||
          question.includes("\0") || Buffer.byteLength(question) > 12 * 1024) throw issue("role_question_invalid");
      const controller = new AbortController();
      roles.set(record, controller);
      let worker;
      try {
        const role = await getLibrary().open(selected, { id, version });
        async function activeModel() {
          controller.signal.throwIfAborted();
          await current();
          const state = await readNativeState(record);
          await current();
          controller.signal.throwIfAborted();
          if (state?.sessionId !== selected.sessionId) throw issue("scope_unavailable");
          try { return modelSelection(state); } catch { throw issue("role_model_unavailable"); }
        }
        const selection = await activeModel();
        const assertCurrent = async () => {
          if (!matchesSelection(selection, await activeModel())) throw issue("role_model_changed");
        };
        worker = await openRoleTransport({ role, selection, parentSessionId: selected.sessionId, record, assertCurrent, signal: controller.signal });
        const answer = await worker.run(question);
        await assertCurrent();
        return { id: worker.id, text: answer };
      } catch (error) {
        if (controller.signal.aborted) throw issue("role_cancelled");
        throw error;
      } finally {
        try { await worker?.stop(); }
        finally { if (roles.get(record) === controller) roles.delete(record); }
      }
    },
    stop(record, _selected, input) {
      if (input !== undefined) throw issue("request_invalid");
      return cancelRole(record);
    },
  };

  for (const [name, operation] of Object.entries(routes)) {
    ipcMain.handle(PREFIX + name, (event, input) => {
      const work = (async () => {
        try {
          const record = recordForEvent(event);
          if (name === "stop") {
            if (disposed || !canAccess(record)) throw issue("scope_unavailable");
            return operation(record, undefined, input);
          }
          const expectedGeneration = generation(record);
          const selected = await scope(record);
          if (name === "run" && generation(record) !== expectedGeneration) throw issue("role_cancelled");
          async function current() {
            if (!same(selected, await scope(record))) throw issue("scope_unavailable");
            if (name === "run" && generation(record) !== expectedGeneration) throw issue("role_cancelled");
          }
          return await operation(record, selected, input, current);
        } catch (error) { throw issue(diagnostic(error).replace(/^skill_/, "")); }
      })();
      pending.add(work);
      return work.finally(() => pending.delete(work));
    });
  }

  return Object.freeze({ cancelRecord, cancelRole, async dispose() {
    disposed = true;
    for (const name of Object.keys(routes)) ipcMain.removeHandler(PREFIX + name);
    for (const controller of roles.values()) controller.abort();
    previews.clear();
    await Promise.allSettled(pending);
  } });
}

module.exports = { registerSkillLibraryIpc };
