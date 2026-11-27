"use strict";

const { createHash, randomUUID } = require("node:crypto");
const path = require("node:path");
const { captureSnapshot, snapshotSelection, validateSnapshotSource, MAX_FILE_BYTES, MAX_SNAPSHOT_BYTES } =
  require("./worktree-snapshot.cjs");
const { isInside, pathKey, realDirectory, statIfPresent, relativePath } = require("./workspace-paths.cjs");

const ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const HASH = /^[0-9a-f]{64}$/;
const SESSION_ID = /^[a-z\d](?:[a-z\d._-]{0,126}[a-z\d])?$/i;
const CAUSES = new Set(["session-archived", "session-closed", "retry"]);
const HOLDERS = new Set(["foreground", "mission", "terminal", "native", "authority"]);
const CHANGEABLE_REFUSALS = new Set(["checkout-dirty", "branch-unmerged", "checkout-locked"]);

function id(value) {
  if (typeof value !== "string" || !ID.test(value)) throw new Error("Invalid archive or managed Worktree ID");
  return value;
}

function digest(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function archiveChecksum(registration, sessionId, manifest) {
  return digest(registration + "\0" + (sessionId ?? "") + "\0" + manifest);
}

function initializeArchiveGc(db) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS worktree_archives (" +
    "archive_id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, session_id TEXT, title TEXT NOT NULL, " +
    "registration TEXT NOT NULL, head TEXT NOT NULL, manifest TEXT NOT NULL, checksum TEXT NOT NULL, created_at INTEGER NOT NULL, " +
    "UNIQUE(workspace_id, checksum));" +
    "CREATE TABLE IF NOT EXISTS worktree_archive_data (" +
    "archive_id TEXT NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL, data BLOB NOT NULL, PRIMARY KEY(archive_id,kind,name));" +
    "CREATE TABLE IF NOT EXISTS worktree_collection_receipts (" +
    "workspace_id TEXT PRIMARY KEY, collection_id TEXT NOT NULL UNIQUE, registration TEXT, head TEXT, cause TEXT NOT NULL, " +
    "state TEXT NOT NULL CHECK(state IN ('pending','held','refused','collecting','collected')), reason TEXT, " +
    "requested_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);"
  );
}

function archiveSummary(row, manifest = JSON.parse(row.manifest)) {
  return {
    archiveId: row.archive_id, workspaceId: row.workspace_id, sessionId: row.session_id,
    title: row.title, head: row.head, checksum: row.checksum, createdAt: row.created_at, snapshot: manifest.coverage,
    ...(manifest.relativeCwd ? { relativeCwd: manifest.relativeCwd } : {}),
  };
}

function collectionSummary(row) {
  return row && {
    collectionId: row.collection_id, workspaceId: row.workspace_id, cause: row.cause,
    state: row.state, reason: row.reason, head: row.head, requestedAt: row.requested_at, updatedAt: row.updated_at,
  };
}

function getArchive(db, archiveId) {
  const row = db.prepare("SELECT * FROM worktree_archives WHERE archive_id=?").get(id(archiveId));
  if (!row) throw new Error("Worktree archive was not found");
  return row;
}

function getCollection(db, workspaceId) {
  return db.prepare("SELECT * FROM worktree_collection_receipts WHERE workspace_id=?").get(workspaceId);
}

function setCollection(db, workspaceId, state, reason = null, head = null) {
  db.prepare("UPDATE worktree_collection_receipts SET state=?,reason=?,head=COALESCE(?,head),updated_at=? WHERE workspace_id=?")
    .run(state, reason, head, Date.now(), workspaceId);
  return collectionSummary(getCollection(db, workspaceId));
}

function readArchive(db, row) {
  if (archiveChecksum(row.registration, row.session_id, row.manifest) !== row.checksum || !OID.test(row.head)) {
    throw new Error("Worktree archive integrity verification failed");
  }
  const manifest = JSON.parse(row.manifest);
  if (manifest?.version !== 1 || manifest.coverage?.baseCommit !== row.head ||
    !Array.isArray(manifest.files) || !Array.isArray(manifest.staged) || !Array.isArray(manifest.tracked)) {
    throw new Error("Worktree archive manifest is invalid");
  }
  const query = db.prepare("SELECT data FROM worktree_archive_data WHERE archive_id=? AND kind=? AND name=?");
  const read = (kind, name, checksum) => {
    const entry = query.get(row.archive_id, kind, name);
    if (!entry?.data || !HASH.test(checksum) || digest(entry.data) !== checksum) throw new Error("Worktree archive read-back verification failed");
    return Buffer.from(entry.data);
  };
  const files = manifest.files.map(({ path: name, image }) => ({
    path: relativePath(name),
    image: image && { ...image, data: read("working", name, image.sha) },
  }));
  const staged = manifest.staged.map(({ oid, checksum }) => {
    if (!OID.test(oid)) throw new Error("Invalid archived Git object");
    return { oid, data: read("staged", oid, checksum) };
  });
  return { files, staged, tracked: manifest.tracked, coverage: manifest.coverage,
    relativeCwd: manifest.relativeCwd && relativePath(manifest.relativeCwd) };
}

function createArchiveGc({ withRegistry, registryTransaction, git, getRecord, actualStatus, registrationProof,
  verifyOriginal, verifyRegistration, gitWorktrees, branchHead, publishWorktree, remove, integration, repositoryAt, directoryIdentity }) {
  const running = new Map();

  async function projectAt(cwd) {
    const repository = await repositoryAt(cwd);
    return { repository, commonIdentity: await directoryIdentity(repository.common) };
  }

  function matchesProject(row, project) {
    if (!project) return true;
    const proof = row.registration && JSON.parse(row.registration);
    return proof && pathKey(proof.common) === pathKey(project.repository.common) && proof.identity?.common === project.commonIdentity;
  }

  async function collectBlobs(cwd, snapshot) {
    const objects = new Map();
    let bytes = 0;
    for (const entry of snapshot.tracked) {
      if (!entry.staged || entry.indexMode === "000000" || objects.has(entry.indexOid)) continue;
      if (!OID.test(entry.indexOid)) throw new Error("Invalid staged Worktree blob");
      const { stdout } = await git(cwd, ["cat-file", "blob", entry.indexOid], [], undefined, "buffer");
      bytes += stdout.length;
      if (stdout.length > MAX_FILE_BYTES || bytes > MAX_SNAPSHOT_BYTES) throw new Error("Staged archive blobs exceed the archive capacity");
      objects.set(entry.indexOid, { data: stdout, checksum: digest(stdout) });
    }
    return objects;
  }

  async function archiveWorktree({ workspaceId, sessionId, sessionCwd, snapshot = {} } = {}) {
    id(workspaceId);
    if (sessionId !== undefined && (typeof sessionId !== "string" || !SESSION_ID.test(sessionId))) {
      throw new Error("Invalid session ID for the Worktree archive");
    }
    const selection = snapshotSelection(snapshot);
    if (!selection) throw new Error("Choose the untracked files to include in the Worktree archive");
    return withRegistry(async (db, state) => {
      const record = getRecord(db, workspaceId);
      const proof = await verifyRegistration(state, record, { allowLegacy: true });
      let relativeCwd;
      if (sessionCwd !== undefined) {
        if (typeof sessionCwd !== "string" || !path.isAbsolute(sessionCwd)) throw new Error("Invalid Worktree archive session directory");
        const selected = await realDirectory(sessionCwd);
        if (pathKey(selected) !== pathKey(record.cwd)) {
          if (!isInside(record.cwd, selected)) throw new Error("The archive session directory is outside the managed Worktree");
          relativeCwd = relativePath(path.relative(record.cwd, selected));
        }
      }
      const current = await actualStatus(state, record, db);
      if (record.phase !== "active" || !current.exists || !current.registered || !current.branchMatches || current.locked || !OID.test(current.head)) {
        throw new Error("The managed Worktree is unavailable for archive");
      }
      const plan = await captureSnapshot(git, record.cwd, selection, current.head, record.branch_ref);
      const blobs = await collectBlobs(record.cwd, plan);
      const manifest = {
        version: 1, coverage: plan.coverage, tracked: plan.tracked,
        ...(relativeCwd ? { relativeCwd } : {}),
        files: plan.files.map(({ path: name, image }) => ({ path: name, image: image && { sha: image.sha, mode: image.mode } }))
          .sort((left, right) => left.path.localeCompare(right.path)),
        staged: [...blobs].map(([oid, blob]) => ({ oid, checksum: blob.checksum })),
      };
      const encoded = JSON.stringify(manifest);
      const registration = JSON.stringify(proof);
      const owner = sessionId ?? record.session_id;
      const checksum = archiveChecksum(registration, owner, encoded);
      const stored = db.prepare("SELECT * FROM worktree_archives WHERE workspace_id=? AND checksum=?");
      const archiveId = randomUUID();
      const ref = "refs/beichen/archives/" + archiveId;
      let pinned = false;
      try {
        return await registryTransaction(db, async () => {
          const repeated = stored.get(workspaceId, checksum);
          if (repeated) {
            readArchive(db, repeated);
            if (await branchHead({ repository: proof.repository }, "refs/beichen/archives/" + repeated.archive_id) !== repeated.head) {
              throw new Error("The archive Git reference changed");
            }
            return archiveSummary(repeated);
          }
          if (JSON.stringify(await verifyRegistration(state, record, { allowLegacy: true })) !== JSON.stringify(proof)) {
            throw new Error("The Worktree changed before archive publication");
          }
          await validateSnapshotSource(git, record.cwd, plan);
          await git(record.repository, ["update-ref", ref, current.head, "0".repeat(current.head.length)]);
          pinned = true;
          db.prepare("INSERT INTO worktree_archives VALUES (?,?,?,?,?,?,?,?,?)").run(
            archiveId, workspaceId, owner, record.title, registration, current.head, encoded, checksum, Date.now());
          const add = db.prepare("INSERT INTO worktree_archive_data VALUES (?,?,?,?)");
          for (const { path: name, image } of plan.files) if (image) add.run(archiveId, "working", name, image.data);
          for (const [oid, blob] of blobs) add.run(archiveId, "staged", oid, blob.data);
          const saved = getArchive(db, archiveId);
          readArchive(db, saved);
          return archiveSummary(saved, manifest);
        });
      } catch (error) {
        if (pinned) await git(record.repository, ["update-ref", "-d", ref, current.head]).catch(() => undefined);
        throw error;
      }
    });
  }

  async function listWorktreeArchives({ workspaceId, cwd } = {}) {
    if (workspaceId !== undefined) id(workspaceId);
    const project = cwd === undefined ? undefined : await projectAt(cwd);
    return withRegistry((db) => {
      const rows = workspaceId === undefined ? db.prepare("SELECT * FROM worktree_archives ORDER BY created_at DESC").all() :
        db.prepare("SELECT * FROM worktree_archives WHERE workspace_id=? ORDER BY created_at DESC").all(workspaceId);
      return rows.filter((row) => matchesProject(row, project)).map((row) => archiveSummary(row));
    });
  }

  async function restoreWorktreeArchive({ archiveId, title, sessionId, projectCwd } = {}) {
    id(archiveId);
    if (title !== undefined && (typeof title !== "string" || !title.trim() || title.length > 120)) throw new Error("Invalid restored Worktree title");
    if (sessionId !== undefined && (typeof sessionId !== "string" || !SESSION_ID.test(sessionId))) {
      throw new Error("Invalid session ID for the restored Worktree");
    }
    const project = projectCwd === undefined ? undefined : await projectAt(projectCwd);
    const { row, plan, proof, repository } = await withRegistry(async (db) => {
      const row = getArchive(db, archiveId);
      if (!matchesProject(row, project)) throw new Error("The archive belongs to a different Git project");
      const plan = readArchive(db, row);
      const proof = JSON.parse(row.registration);
      const repository = await verifyOriginal(proof);
      const head = await branchHead({ repository: repository.root }, "refs/beichen/archives/" + archiveId);
      if (head !== row.head) throw new Error("The protected archive Git revision changed");
      return { row, plan, proof, repository };
    });
    for (const { oid, data } of plan.staged) {
      const computed = await git(repository.root, ["hash-object", "-t", "blob", "--stdin"], [], data);
      if (computed.stdout.trimEnd() !== oid) throw new Error("Archived Git blob does not match its identity");
      if ((await git(repository.root, ["cat-file", "-e", oid + "^{blob}"], [1, 128])).code !== 0) {
        await git(repository.root, ["hash-object", "-t", "blob", "-w", "--stdin"], [], data);
      }
    }
    const verifySource = async () => {
      await verifyOriginal(proof);
      if (project && !matchesProject(row, await projectAt(projectCwd))) throw new Error("The archive project changed before restore");
      if (await branchHead({ repository: repository.root }, "refs/beichen/archives/" + archiveId) !== row.head) {
        throw new Error("The protected archive Git revision changed");
      }
    };
    const worktree = await publishWorktree({
      repository, head: row.head, targetRef: proof.targetRef, plan,
      title: title?.trim() || ("Restored " + row.title).slice(0, 120), sessionId, entryId: archiveId, verifySource,
    });
    const candidate = plan.relativeCwd ? path.join(worktree.cwd, plan.relativeCwd) : worktree.cwd;
    const selectedCwd = await realDirectory(candidate);
    if (pathKey(selectedCwd) !== pathKey(worktree.cwd) && !isInside(worktree.cwd, selectedCwd)) {
      throw new Error("The restored session directory is outside its managed Worktree");
    }
    return { archive: archiveSummary(row), worktree, selectedCwd };
  }

  async function requestWorktreeCollection({ workspaceId, cause } = {}) {
    id(workspaceId);
    if (!CAUSES.has(cause)) throw new Error("An explicit Worktree lifecycle event is required");
    return withRegistry((db) => registryTransaction(db, () => {
      const old = getCollection(db, workspaceId);
      if (old) return old.state === "refused" && old.registration && (cause === "retry" || CHANGEABLE_REFUSALS.has(old.reason)) ?
        setCollection(db, workspaceId, "pending") : collectionSummary(old);
      const record = getRecord(db, workspaceId);
      let registration;
      try { registration = registrationProof(record); } catch {}
      const now = Date.now();
      db.prepare("INSERT INTO worktree_collection_receipts VALUES (?,?,?,?,?,?,?,?,?)").run(
        workspaceId, randomUUID(), registration ? JSON.stringify(registration) : null, null, cause,
        registration ? "pending" : "refused", registration ? null : "unverified-registration", now, now);
      return collectionSummary(getCollection(db, workspaceId));
    }));
  }

  async function listWorktreeCollections({ workspaceId, cwd } = {}) {
    if (workspaceId !== undefined) id(workspaceId);
    const project = cwd === undefined ? undefined : await projectAt(cwd);
    return withRegistry((db) => {
      const rows = workspaceId === undefined ? db.prepare("SELECT * FROM worktree_collection_receipts ORDER BY requested_at").all() :
        db.prepare("SELECT * FROM worktree_collection_receipts WHERE workspace_id=?").all(workspaceId);
      return rows.filter((row) => matchesProject(row, project)).map(collectionSummary);
    });
  }

  async function noLiveCheckout(proof) {
    await verifyOriginal(proof);
    const stillRegistered = (await gitWorktrees({ repository: proof.repository })).some(
      (entry) => pathKey(entry.cwd) === pathKey(proof.cwd) || entry.branch === proof.branchRef);
    return !stillRegistered && !await statIfPresent(proof.cwd);
  }

  async function executeCollection(workspaceId, row, proof) {
    const phase = await withRegistry(async (db, state) => {
      if (!db.prepare("SELECT 1 FROM worktrees WHERE workspace_id=?").get(workspaceId)) {
        if (row.head && await noLiveCheckout(proof) && !await branchHead({ repository: proof.repository }, proof.branchRef)) {
          return registryTransaction(db, () => setCollection(db, workspaceId, "collected"));
        }
        return registryTransaction(db, () => setCollection(db, workspaceId, "refused", "registration-missing"));
      }
      const record = getRecord(db, workspaceId);
      if (JSON.stringify(await verifyRegistration(state, record)) !== row.registration) throw new Error("Worktree identity changed");
      const current = await actualStatus(state, record, db);
      let reason;
      if (!current.exists || !current.registered || !current.branchMatches) {
        if (!row.head || !await noLiveCheckout(proof)) reason = "checkout-changed";
      } else if (current.locked) {
        reason = "checkout-locked";
      } else if (!current.clean) {
        reason = "checkout-dirty";
      } else if (!current.merged) {
        reason = "branch-unmerged";
      } else if (row.head && current.head !== row.head) {
        reason = "branch-changed";
      }
      if (!reason && db.prepare("SELECT 1 FROM worktree_previews WHERE workspace_id=? AND phase<>'returned'").get(workspaceId)) {
        return registryTransaction(db, () => setCollection(db, workspaceId, "held", "preview"));
      }
      if (!reason && db.prepare("SELECT 1 FROM worktree_merges WHERE workspace_id=? AND phase IN ('preparing','conflicts','ready')").get(workspaceId)) {
        return registryTransaction(db, () => setCollection(db, workspaceId, "held", "integration"));
      }
      return registryTransaction(db, () => reason ? setCollection(db, workspaceId, "refused", reason) :
        setCollection(db, workspaceId, "collecting", null, row.head ?? current.head));
    });
    if (phase.state !== "collecting") return phase;
    for (const receipt of await integration.listMerges({ workspaceId })) {
      if (receipt.phase === "applied") await integration.closeMerge(receipt);
    }
    await remove({ workspaceId, expected: { registration: proof, head: phase.head } });
    if (!await noLiveCheckout(proof) || await branchHead({ repository: proof.repository }, proof.branchRef)) {
      throw new Error("Worktree collection could not be verified");
    }
    return withRegistry((db) => registryTransaction(db, () => setCollection(db, workspaceId, "collected")));
  }

  function processWorktreeCollection({ workspaceId, withFence } = {}) {
    id(workspaceId);
    if (typeof withFence !== "function") throw new Error("Collection requires the foreground, Mission and native lease controller");
    if (running.has(workspaceId)) return running.get(workspaceId);
    const operation = (async () => {
      const row = await withRegistry((db) => getCollection(db, workspaceId));
      if (!row || row.state === "refused" || row.state === "collected") return collectionSummary(row);
      const proof = JSON.parse(row.registration);
      let changed = false;
      try {
        const result = await withFence({ workspaceId, cwd: proof.cwd, repository: proof.repository }, async () => {
          if (changed) throw new Error("The collection authority was used more than once");
          changed = true;
          return executeCollection(workspaceId, row, proof);
        });
        if (changed) return result;
        const reason = HOLDERS.has(result?.held) ? result.held : "authority";
        return withRegistry((db) => registryTransaction(db, () => setCollection(db, workspaceId, "held", reason)));
      } catch {
        return withRegistry((db) => registryTransaction(db, () => {
          const latest = getCollection(db, workspaceId);
          // Git removal may already have crossed the database boundary.
          // Keep the verified head for restart reconciliation.
          if (latest?.state === "collected") return collectionSummary(latest);
          if (latest?.state === "collecting") return setCollection(db, workspaceId, "held", "verification-pending");
          return setCollection(db, workspaceId, changed ? "refused" : "held", changed ? "identity-or-operation-changed" : "authority");
        }));
      }
    })().finally(() => running.delete(workspaceId));
    running.set(workspaceId, operation);
    return operation;
  }

  return {
    archiveWorktree, listWorktreeArchives, restoreWorktreeArchive,
    requestWorktreeCollection, listWorktreeCollections, processWorktreeCollection,
  };
}

function createWorkspaceLifecycleEvents({ workspace, resolveSessionWorkspace, withCollectionFence,
  withArchiveFence = (_scope, archive) => archive(), publishArchive = () => {}, notify = () => {} }) {
  if (typeof resolveSessionWorkspace !== "function" || typeof withCollectionFence !== "function") {
    throw new Error("Worktree lifecycle events need a session and native lease controller");
  }
  const operations = new Set();
  let closing;

  function track(operation) {
    if (closing) return Promise.reject(new Error("Workspace lifecycle events are closing"));
    const active = Promise.resolve().then(operation);
    operations.add(active);
    active.then(() => operations.delete(active), () => operations.delete(active));
    return active;
  }

  function report(value) {
    if (value) {
      try { notify(value); } catch { /* A closed renderer cannot undo a receipt. */ }
    }
    return value;
  }

  async function process(workspaceId) {
    return report(await workspace.processWorktreeCollection({ workspaceId, withFence: withCollectionFence }));
  }

  async function request(workspaceId, cause) {
    const receipt = report(await workspace.requestWorktreeCollection({ workspaceId, cause }));
    return receipt.state === "pending" || receipt.state === "held" || receipt.state === "collecting" ?
      process(workspaceId) : receipt;
  }

  async function binding(sessionId) {
    const observed = await resolveSessionWorkspace(sessionId);
    return typeof observed === "string" ? { workspaceId: observed } : observed;
  }

  return {
    sessionArchived({ sessionId, snapshot } = {}) {
      return track(async () => {
        const selected = await binding(sessionId);
        if (!selected?.workspaceId) return undefined;
        const { workspaceId, cwd: sessionCwd } = selected;
        const authority = { workspaceId, sessionId, sessionCwd };
        const archive = await withArchiveFence(authority, async () => {
          const saved = await workspace.archiveWorktree({ ...authority, snapshot });
          await publishArchive(authority, saved);
          return saved;
        });
        report(archive);
        return { archive, collection: await request(workspaceId, "session-archived") };
      });
    },
    sessionClosed({ sessionId } = {}) {
      return track(async () => {
        const workspaceId = (await binding(sessionId))?.workspaceId;
        return workspaceId && request(workspaceId, "session-closed");
      });
    },
    archivePublished({ workspaceId } = {}) {
      return track(() => request(id(workspaceId), "session-archived"));
    },
    released({ workspaceId, holder } = {}) {
      if (!HOLDERS.has(holder) || holder === "authority") throw new Error("Invalid Worktree lease release");
      return track(() => process(id(workspaceId)));
    },
    retry({ workspaceId } = {}) {
      return track(() => request(id(workspaceId), "retry"));
    },
    start() {
      return track(async () => {
        const receipts = await workspace.listWorktreeCollections();
        const results = [];
        for (const receipt of receipts) {
          if (closing) break;
          if (receipt.state === "pending" || receipt.state === "held" || receipt.state === "collecting") {
            results.push(await process(receipt.workspaceId));
          }
        }
        return results;
      });
    },
    dispose() { return closing ??= Promise.allSettled(operations); },
  };
}

module.exports = { createArchiveGc, initializeArchiveGc, createWorkspaceLifecycleEvents };
