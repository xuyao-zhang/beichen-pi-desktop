"use strict";

const fs = require("node:fs");
const fsp = require("node:fs/promises");
const { randomUUID, createHash } = require("node:crypto");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { pathKey } = require("../workspace/workspace-paths.cjs");
const { object, identifier, integer, array, text, validatePublication, evaluateInteractive } = require("./schema.cjs");

function hash(value) { return createHash("sha256").update(value).digest("hex"); }

function processExists(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === "EPERM"; }
}

async function authorizeScope(scope) {
  if (typeof scope?.root !== "string" || !path.isAbsolute(scope.root)) throw new Error("Artifacts require a bound workspace");
  const sessionId = identifier(scope.sessionId, "session ID");
  const taskId = scope.taskId == null ? "" : identifier(scope.taskId, "task ID");
  const root = await fsp.realpath(scope.root);
  if (!(await fsp.stat(root)).isDirectory() || root.toLowerCase().split(path.sep).some((item) => [".codex", ".claude", ".gemini", ".git", ".pi"].includes(item))) {
    throw new Error("Artifacts require a project workspace");
  }
  return { root, key: pathKey(root), sessionId, taskId };
}

function artifactRecord(row, withContent = false) {
  return { id: row.artifact_id, kind: row.kind, title: row.title, revision: row.revision, contentHash: row.content_hash,
    createdAt: row.created_at, updatedAt: row.published_at, ...(row.request_id ? { sourceRequestId: row.request_id } : {}),
    ...(withContent ? { content: JSON.parse(row.content_json) } : {}) };
}

function commentRecord(row) {
  return { id: row.id, artifactId: row.artifact_id, revision: row.revision, contentHash: row.content_hash, anchor: JSON.parse(row.anchor_json),
    body: row.body, version: row.version, state: row.state, createdAt: row.created_at,
    ...(row.resolved_at ? { resolution: { text: row.resolution, revision: row.resolved_revision, at: row.resolved_at } } : {}),
    ...(row.addressed_revision ? { addressedRevision: row.addressed_revision } : {}) };
}

function feedbackRecord(row) {
  return { id: row.id, artifactId: row.artifact_id, revision: row.revision, contentHash: row.content_hash, commentIds: JSON.parse(row.comments_json),
    state: row.state, createdAt: row.created_at, updatedAt: row.updated_at, ...(row.received_at ? { receivedAt: row.received_at } : {}) };
}

function sectionText(kind, content, sectionId) {
  if (!sectionId) return content.overview ?? JSON.stringify(content, null, 2);
  if (kind === "plan") return content.sections.find(({ id }) => id === sectionId)?.body;
  if (kind === "architecture") {
    const node = content.nodes.find(({ id }) => id === sectionId);
    return node?.description ?? node?.label;
  }
  if (kind === "verification") {
    const check = content.checks.find(({ id }) => id === sectionId);
    if (check) return check.evidence ?? check.label;
    const step = content.steps?.find(({ id }) => id === sectionId);
    return step?.domSummary ?? step?.title;
  }
  if (kind === "canvas") {
    if (sectionId === "canvas" || sectionId === "source") return content.html ?? content.mcpUi?.uri ?? content.overview ?? "canvas";
    return content.overview ?? content.html ?? content.mcpUi?.uri;
  }
  return content.views.find(({ id }) => id === sectionId)?.title;
}

function validatedAnchor(artifact, anchor) {
  const section = anchor?.sectionId === undefined ? undefined : identifier(anchor.sectionId, "section ID");
  const body = sectionText(artifact.kind, JSON.parse(artifact.content_json), section);
  if (typeof body !== "string") throw new Error("The artifact anchor does not exist");
  if (anchor?.kind === "section") {
    object(anchor, ["kind", "sectionId"], "section anchor");
    if (!section) throw new Error("A section anchor needs an exact section ID");
    return { kind: "section", sectionId: section };
  }
  object(anchor, ["kind", "sectionId", "startLine", "endLine", "quote"], "line anchor");
  if (anchor.kind !== "lines") throw new Error("Unsupported artifact anchor");
  const lines = body.split("\n");
  const startLine = integer(anchor.startLine, 1, lines.length, "start line");
  const endLine = integer(anchor.endLine, startLine, Math.min(lines.length, startLine + 39), "end line");
  const quote = lines.slice(startLine - 1, endLine).join("\n");
  if (quote !== text(anchor.quote, 8_192, "selection quote")) throw new Error("The selected lines no longer match the artifact");
  return { kind: "lines", sectionId: section, startLine, endLine, quote };
}

class ArtifactStore {
  constructor({ databasePath, resolveRecording }) {
    if (typeof databasePath !== "string" || !path.isAbsolute(databasePath)) throw new Error("Artifacts need an absolute app-owned database path");
    fs.mkdirSync(path.dirname(databasePath), { recursive: true, mode: 0o700 });
    const info = fs.lstatSync(databasePath, { throwIfNoEntry: false });
    if (info && (!info.isFile() || info.isSymbolicLink())) throw new Error("Invalid artifact database location");
    this.resolveRecording = resolveRecording;
    this.db = new DatabaseSync(databasePath);
    try {
      this.db.exec("PRAGMA busy_timeout = 3000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
      if (this.db.prepare("PRAGMA user_version").get().user_version > 1) throw new Error("Unsupported artifact database version");
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS artifacts (id TEXT PRIMARY KEY, scope_key TEXT NOT NULL, session_id TEXT NOT NULL,
          task_id TEXT NOT NULL, kind TEXT NOT NULL, head INTEGER NOT NULL, created_at INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS artifact_scope ON artifacts(scope_key,session_id,task_id);
        CREATE TABLE IF NOT EXISTS artifact_versions (artifact_id TEXT NOT NULL REFERENCES artifacts(id), revision INTEGER NOT NULL,
          title TEXT NOT NULL, content_json TEXT NOT NULL, content_hash TEXT NOT NULL, published_at INTEGER NOT NULL, request_id TEXT,
          PRIMARY KEY(artifact_id,revision));
        CREATE TABLE IF NOT EXISTS artifact_comments (id TEXT PRIMARY KEY, artifact_id TEXT NOT NULL REFERENCES artifacts(id), revision INTEGER NOT NULL,
          content_hash TEXT NOT NULL, anchor_json TEXT NOT NULL, body TEXT NOT NULL, version INTEGER NOT NULL, state TEXT NOT NULL,
          created_at INTEGER NOT NULL, resolution TEXT, resolved_revision INTEGER, resolved_at INTEGER);
        CREATE INDEX IF NOT EXISTS artifact_comment_scope ON artifact_comments(artifact_id,created_at);
        CREATE TABLE IF NOT EXISTS artifact_feedback (id TEXT PRIMARY KEY, artifact_id TEXT NOT NULL REFERENCES artifacts(id), revision INTEGER NOT NULL,
          content_hash TEXT NOT NULL, comments_json TEXT NOT NULL, body TEXT NOT NULL, state TEXT NOT NULL, created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL, attempt TEXT, message_hash TEXT, received_at INTEGER, dispatch_pid INTEGER);
        PRAGMA user_version = 1;
      `);
      // Additive: the revision that answered a delivered comment. Older builds ignore it.
      if (!this.db.prepare("PRAGMA table_info(artifact_comments)").all().some(({ name }) => name === "addressed_revision")) {
        this.db.exec("ALTER TABLE artifact_comments ADD COLUMN addressed_revision INTEGER");
      }
    } catch (error) { this.db.close(); throw error; }
  }

  transaction(run) {
    this.db.exec("BEGIN IMMEDIATE");
    try { const value = run(); this.db.exec("COMMIT"); return value; }
    catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }

  owned(scope, id) {
    const art = this.db.prepare("SELECT * FROM artifacts WHERE id=? AND scope_key=? AND session_id=? AND task_id=?")
      .get(identifier(id, "ID"), scope.key, scope.sessionId, scope.taskId);
    if (!art) throw new Error("Artifact is unavailable in this scope");
    return art;
  }

  version(art, revision = art.head) {
    const row = this.db.prepare("SELECT * FROM artifact_versions WHERE artifact_id=? AND revision=?")
      .get(art.id, integer(revision, 1, Number.MAX_SAFE_INTEGER, "revision"));
    if (!row) throw new Error("Artifact revision is unavailable");
    return { ...row, kind: art.kind, created_at: art.created_at };
  }

  current(art, revision, contentHash) {
    if (art.head !== revision) throw new Error("Artifact revision has changed");
    const latest = this.version(art);
    if (latest.content_hash !== contentHash) throw new Error("Artifact content has changed");
    return latest;
  }

  async publish(authority, input) {
    const scope = await authorizeScope(authority);
    const publication = await validatePublication(scope, input, this.resolveRecording);
    return this.transaction(() => {
      const now = Date.now();
      const art = publication.id ? this.owned(scope, publication.id) : undefined;
      if (art && (art.head !== publication.baseRevision || art.kind !== publication.kind)) throw new Error("Artifact kind or base revision has changed");
      let request;
      if (publication.sourceRequestId) {
        if (!art) throw new Error("Feedback requires a revision of an existing artifact");
        request = this.db.prepare("SELECT * FROM artifact_feedback WHERE id=? AND artifact_id=?").get(publication.sourceRequestId, art.id);
        // The owning session can cite only a request it was sent: a request
        // that is still being dispatched, or whose receipt was lost, is proven
        // received by that citation (request IDs are random and never shown to Pi otherwise).
        if (!request || !["delivered", "dispatching", "unconfirmed"].includes(request.state) || request.revision !== art.head) {
          throw new Error("Feedback was not delivered against this artifact revision");
        }
      }
      const id = art?.id ?? randomUUID();
      const revision = (art?.head ?? 0) + 1;
      const contentHash = hash(JSON.stringify([publication.kind, publication.title, publication.json]));
      if (!art) this.db.prepare("INSERT INTO artifacts VALUES (?,?,?,?,?,?,?)").run(id, scope.key, scope.sessionId, scope.taskId, publication.kind, revision, now);
      else this.db.prepare("UPDATE artifacts SET head=? WHERE id=?").run(revision, id);
      this.db.prepare("INSERT INTO artifact_versions VALUES (?,?,?,?,?,?,?)").run(id, revision, publication.title, publication.json, contentHash, now, publication.sourceRequestId ?? null);
      if (request) {
        if (request.state !== "delivered") this.db.prepare("UPDATE artifact_feedback SET state='delivered',received_at=?,updated_at=? WHERE id=?").run(now, now, request.id);
        // The comments the revision answers stay open for the owner to resolve or reopen.
        const addressed = this.db.prepare("UPDATE artifact_comments SET addressed_revision=? WHERE id=? AND artifact_id=? AND state='open'");
        for (const commentId of JSON.parse(request.comments_json)) addressed.run(revision, commentId, id);
      }
      return artifactRecord(this.version(this.owned(scope, id)), true);
    });
  }

  async list(authority) {
    const scope = await authorizeScope(authority);
    return this.db.prepare(`SELECT v.*,a.kind,a.created_at FROM artifacts a JOIN artifact_versions v ON a.id=v.artifact_id AND a.head=v.revision
      WHERE a.scope_key=? AND a.session_id=? AND a.task_id=? ORDER BY v.published_at DESC,a.id LIMIT 200`)
      .all(scope.key, scope.sessionId, scope.taskId).map((row) => artifactRecord(row));
  }

  async read(authority, id, revision) {
    const scope = await authorizeScope(authority);
    return artifactRecord(this.version(this.owned(scope, id), revision), true);
  }

  async evaluate(authority, input) {
    object(input, ["id", "revision", "contentHash", "controls"], "interactive evaluation");
    const scope = await authorizeScope(authority);
    const art = this.owned(scope, input.id);
    if (art.kind !== "interactive") throw new Error("Artifact does not contain interactive data");
    return evaluateInteractive(JSON.parse(this.current(art, input.revision, input.contentHash).content_json), input.controls);
  }

  async comments(authority, artifactId, revision) {
    const scope = await authorizeScope(authority);
    const art = this.owned(scope, artifactId);
    if (revision !== undefined) this.version(art, revision);
    const where = revision === undefined ? "" : " AND revision=?";
    return this.db.prepare(`SELECT * FROM artifact_comments WHERE artifact_id=?${where} ORDER BY created_at,id`)
      .all(...(revision === undefined ? [art.id] : [art.id, revision])).map(commentRecord);
  }

  async addComment(authority, input) {
    object(input, ["artifactId", "revision", "contentHash", "anchor", "body"], "comment");
    const scope = await authorizeScope(authority);
    return this.transaction(() => {
      const art = this.owned(scope, input.artifactId);
      const version = this.current(art, input.revision, input.contentHash);
      const anchor = validatedAnchor(version, input.anchor);
      const id = randomUUID();
      this.db.prepare(`INSERT INTO artifact_comments (id,artifact_id,revision,content_hash,anchor_json,body,version,state,created_at)
        VALUES (?,?,?,?,?,?,1,'open',?)`).run(id, art.id, version.revision, version.content_hash, JSON.stringify(anchor), text(input.body, 8_192, "comment body"), Date.now());
      return commentRecord(this.db.prepare("SELECT * FROM artifact_comments WHERE id=?").get(id));
    });
  }

  async resolveComment(authority, input) {
    object(input, ["artifactId", "id", "revision", "contentHash", "expectedVersion", "resolution"], "resolution");
    const scope = await authorizeScope(authority);
    return this.transaction(() => {
      const art = this.owned(scope, input.artifactId);
      this.current(art, input.revision, input.contentHash);
      const id = identifier(input.id, "comment ID");
      const version = integer(input.expectedVersion, 1, Number.MAX_SAFE_INTEGER, "comment version");
      const changes = this.db.prepare(`UPDATE artifact_comments SET state='resolved',version=version+1,resolution=?,resolved_revision=?,resolved_at=?
        WHERE id=? AND artifact_id=? AND version=? AND state='open'`).run(text(input.resolution, 8_192, "resolution text"), art.head, Date.now(), id, art.id, version).changes;
      if (!changes) throw new Error("Comment state or version has changed");
      return commentRecord(this.db.prepare("SELECT * FROM artifact_comments WHERE id=?").get(id));
    });
  }

  async queueFeedback(authority, input) {
    object(input, ["artifactId", "revision", "contentHash", "commentIds"], "feedback request");
    const scope = await authorizeScope(authority);
    return this.transaction(() => {
      const art = this.owned(scope, input.artifactId);
      const version = this.current(art, input.revision, input.contentHash);
      const ids = array(input.commentIds, 1, 24, "feedback comments").map((id) => identifier(id, "comment ID"));
      if (new Set(ids).size !== ids.length) throw new Error("Duplicate feedback comments");
      const find = this.db.prepare("SELECT * FROM artifact_comments WHERE id=? AND artifact_id=? AND revision=? AND state='open'");
      const comments = ids.map((id) => {
        const row = find.get(id, art.id, version.revision);
        if (!row) throw new Error("Feedback must target open comments on the current revision");
        return { anchor: JSON.parse(row.anchor_json), body: row.body };
      });
      const body = JSON.stringify({ artifactId: art.id, revision: version.revision, title: version.title, comments }, null, 2);
      if (Buffer.byteLength(body, "utf8") > 96 * 1024) throw new Error("Artifact feedback is too large to steer in one message");
      const id = randomUUID(), now = Date.now();
      this.db.prepare(`INSERT INTO artifact_feedback (id,artifact_id,revision,content_hash,comments_json,body,state,created_at,updated_at)
        VALUES (?,?,?,?,?,?,'queued',?,?)`).run(id, art.id, version.revision, version.content_hash, JSON.stringify(ids), body, now, now);
      return feedbackRecord(this.request(scope, id));
    });
  }

  request(scope, id) {
    const row = this.db.prepare("SELECT * FROM artifact_feedback WHERE id=?").get(identifier(id, "feedback request ID"));
    if (!row) throw new Error("Feedback request is unavailable");
    this.owned(scope, row.artifact_id);
    return row;
  }

  async feedback(authority, artifactId) {
    const scope = await authorizeScope(authority);
    const art = this.owned(scope, artifactId);
    return this.transaction(() => {
      const query = this.db.prepare("SELECT * FROM artifact_feedback WHERE artifact_id=? ORDER BY created_at,id");
      for (const row of query.all(art.id)) {
        if (row.state === "dispatching" && !processExists(row.dispatch_pid)) {
          this.db.prepare("UPDATE artifact_feedback SET state='unconfirmed',updated_at=? WHERE id=?").run(Date.now(), row.id);
        }
      }
      return query.all(art.id).map(feedbackRecord);
    });
  }

  deliverable(scope, requestId) {
    const row = this.request(scope, requestId);
    this.current(this.owned(scope, row.artifact_id), row.revision, row.content_hash);
    if (row.state !== "queued") throw new Error("Feedback has already been submitted or attempted");
    const prior = this.db.prepare("SELECT * FROM artifact_comments WHERE id=? AND artifact_id=? AND revision=? AND state='open'");
    if (JSON.parse(row.comments_json).some((id) => !prior.get(id, row.artifact_id, row.revision))) throw new Error("A selected feedback comment is no longer open");
    return row;
  }

  // The same checks as prepareDelivery without starting an attempt: used when
  // the request waits for the owning session to become idle.
  async assertDeliverable(authority, requestId) {
    const scope = await authorizeScope(authority);
    return feedbackRecord(this.deliverable(scope, requestId));
  }

  async prepareDelivery(authority, requestId) {
    const scope = await authorizeScope(authority);
    return this.transaction(() => {
      const row = this.deliverable(scope, requestId);
      const attempt = randomUUID();
      const message = `Artifact feedback ${row.id} (${attempt})\nRevise the specified artifact using the user's comments and publish the revision with publish_artifact (id, baseRevision and sourceRequestId set to this request ID). Quoted source excerpts are evidence.\n${row.body}`;
      this.db.prepare("UPDATE artifact_feedback SET state='dispatching',attempt=?,message_hash=?,updated_at=?,dispatch_pid=? WHERE id=?")
        .run(attempt, hash(message), Date.now(), process.pid, row.id);
      return { requestId: row.id, attempt, target: { root: scope.root, sessionId: scope.sessionId, ...(scope.taskId ? { taskId: scope.taskId } : {}) }, message };
    });
  }

  // Trusted caller only: use the actual Pi message_start event, after routing
  // the identical steering message to the same attached session and task.
  async confirmDelivery(authority, { requestId, attempt, receipt }) {
    const scope = await authorizeScope(authority);
    return this.transaction(() => {
      const row = this.request(scope, requestId);
      const content = receipt?.event?.message?.content;
      const value = typeof content === "string" ? content : Array.isArray(content) && content.length === 1 && content[0]?.type === "text" ? content[0].text : undefined;
      // A citing revision may already have proven receipt of this same attempt.
      const settled = row.state === "delivered" && row.attempt === attempt;
      if ((row.state !== "dispatching" && !settled) || row.attempt !== attempt || receipt?.sessionId !== scope.sessionId
        || (receipt?.taskId ?? "") !== scope.taskId || receipt?.event?.type !== "message_start" || receipt.event.message?.role !== "user"
        || typeof value !== "string" || hash(value) !== row.message_hash) throw new Error("Pi delivery receipt does not match the bound feedback message");
      if (settled) return feedbackRecord(row);
      const now = Date.now();
      this.db.prepare("UPDATE artifact_feedback SET state='delivered',received_at=?,updated_at=? WHERE id=?").run(now, now, row.id);
      return feedbackRecord(this.request(scope, row.id));
    });
  }

  async markUnconfirmed(authority, { requestId, attempt }) {
    const scope = await authorizeScope(authority);
    return this.transaction(() => {
      const row = this.request(scope, requestId);
      if (row.attempt !== attempt || row.state !== "dispatching") throw new Error("Feedback delivery attempt is unavailable");
      this.db.prepare("UPDATE artifact_feedback SET state='unconfirmed',updated_at=? WHERE id=?").run(Date.now(), row.id);
      return feedbackRecord(this.request(scope, row.id));
    });
  }

  close() { this.db.close(); }
}

module.exports = { ArtifactStore, authorizeScope };
