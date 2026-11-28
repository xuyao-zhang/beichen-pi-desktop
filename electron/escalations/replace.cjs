"use strict";

const { execFile } = require("node:child_process");
const fs = require("node:fs/promises");
const path = require("node:path");
const { promisify } = require("node:util");
const { directStat, readSource } = require("../ecosystem/source-files.cjs");
const { issue, sha, MAX_FILE } = require("./scope.cjs");

const exec = promisify(execFile);
const ID = /^[a-f0-9]{32}$/;

function identity(info) { return [info.dev, info.ino].join(":"); }

async function contents(file) {
  const info = await directStat(file, "file", true);
  if (!info) return undefined;
  const source = await readSource(file, MAX_FILE);
  const after = await directStat(file, "file", true);
  if (!source || !after || identity(after) !== identity(info) || after.mtimeNs !== info.mtimeNs || after.size !== info.size) {
    throw issue("file_changed");
  }
  return { identity: identity(info), sha: sha(source.bytes) };
}

function same(left, right) { return Boolean(left && right && left.identity === right.identity && left.sha === right.sha); }

function auxiliaries({ id, target }) {
  if (!ID.test(id) || target.parent !== path.dirname(target.file)) throw issue("receipt_invalid");
  const stem = path.join(target.parent, ".beichen-approval-" + id);
  return { stage: stem + ".stage", backup: stem + ".backup" };
}

function createWindowsFileReplacement({ helperPath }) {
  let observed;
  async function call(args, expected) {
    if (process.platform !== "win32" || process.arch !== "x64" || !path.isAbsolute(helperPath ?? "") ||
      !await directStat(helperPath, "file", true)) throw issue("update_unavailable");
    try {
      const result = await exec(helperPath, args, { windowsHide: true, timeout: 6000, maxBuffer: 4096 });
      if (result.stdout.trim() !== expected) throw issue("native_update_refused");
    } catch { throw issue("native_update_refused"); }
  }

  async function available() {
    observed ??= call(["probe"], "beichen-approved-file-v1").then(() => true, () => false);
    const result = await observed;
    if (!result) observed = undefined;
    return result;
  }

  async function native(operation, target, previous, replacementPath, replacement, backup = "-") {
    await call([operation, target.file, target.parentIdentity, previous?.identity ?? "-", previous?.sha ?? "-",
      replacementPath, replacement.identity, replacement.sha, backup], "beichen-approved-file-complete");
  }

  async function verifyParent(target) {
    if (identity(await directStat(target.parent, "directory")) !== target.parentIdentity) throw issue("file_changed");
  }

  async function eraseOwned(file, expected) {
    const info = await contents(file);
    if (!info) return;
    if (!same(info, expected)) throw issue("recovery_required");
    await fs.unlink(file);
  }

  async function settle(receipt, committed) {
    const { target, prior, installed } = receipt;
    const { stage, backup } = auxiliaries(receipt);
    await verifyParent(target);
    const [now, old, staged] = await Promise.all([contents(target.file), contents(backup), contents(stage)]);
    if (committed) {
      if (!same(now, installed) || (old && !same(old, prior)) || staged) throw issue("recovery_required");
      await eraseOwned(backup, prior);
      return;
    }
    if (same(now, prior) && !old) {
      if (staged && !same(staged, installed)) throw issue("recovery_required");
      await eraseOwned(stage, installed);
      return;
    }
    if (!old && same(staged, installed) && now && !same(now, installed)) {
      await eraseOwned(stage, installed);
      return;
    }
    if (same(now, installed) && same(old, prior) && !staged) {
      await native("restore", target, installed, backup, prior);
      if (!same(await contents(target.file), prior)) throw issue("recovery_required");
      return;
    }
    if (!now && same(old, prior) && same(staged, installed)) {
      await native("recover-missing", target, undefined, backup, prior);
      if (!same(await contents(target.file), prior)) throw issue("recovery_required");
      await eraseOwned(stage, installed);
      return;
    }
    throw issue("recovery_required");
  }

  async function update({ id, actorScope, request, target, store, authorize, commit }) {
    if (!await available()) throw issue("update_unavailable");
    const prior = { identity: target.identity, sha: request.expectedSha };
    const receipt = { id, target, prior, ownerPid: process.pid };
    const { stage, backup } = auxiliaries(receipt);
    const key = target.capabilityKey;
    let completed = false;
    let result;
    await authorize();
    await verifyParent(target);
    await authorize();
    store.beginUpdate(actorScope.projectKey, key, receipt);
    try {
      const handle = await fs.open(stage, "wx", 0o600);
      try {
        const info = await handle.stat({ bigint: true });
        receipt.installed = { identity: identity(info), sha: request.expectedAfter };
        await handle.writeFile(request.bytes);
        await handle.sync();
      } finally { await handle.close(); }
      store.stageUpdate(key, id, receipt);
      await authorize();
      await native("replace", target, prior, stage, receipt.installed, backup);
      const [now, old] = await Promise.all([contents(target.file), contents(backup)]);
      if (!same(now, receipt.installed) || !same(old, prior)) throw issue("recovery_required");
      await authorize();
      result = commit({ targetKey: key, installedIdentity: receipt.installed.identity });
      completed = true;
    } catch (error) {
      try {
        await settle(receipt, false);
        store.finishUpdate(key, id);
      } catch { throw issue("recovery_required"); }
      throw error;
    } finally {
      if (completed) {
        try {
          await settle(receipt, true);
          store.finishUpdate(key, id);
        } catch { /* Durable committed evidence allows a later scoped cleanup. */ }
      }
    }
    return result;
  }

  return { available, update, settle };
}

module.exports = { createWindowsFileReplacement };
