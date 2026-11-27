"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { pathKey } = require("../workspace/workspace-paths.cjs");
const { issue } = require("./git.cjs");

const OWNER = /^[a-z\d](?:[a-z\d-]{0,38})$/i;
const REPO = /^[a-z\d._-]{1,100}$/i;
const TOKEN = /^[a-zA-Z0-9_.-]{8,512}$/;
const OPERATIONS = new Set(["pull-request", "checks", "push"]);

function slug(owner, repo) {
  if (typeof owner !== "string" || typeof repo !== "string" || !OWNER.test(owner) || !REPO.test(repo) ||
      repo === "." || repo === "..") throw issue("github_target_invalid");
  return { owner: owner.toLowerCase(), repo: repo.toLowerCase() };
}

function githubRepository(destination) {
  const url = new URL(destination);
  if (url.origin !== "https://github.com" || url.username || url.password || url.search || url.hash) throw issue("github_target_invalid");
  const [, owner, repository, ...extra] = url.pathname.split("/");
  if (extra.length) throw issue("github_target_invalid");
  return slug(owner, repository?.replace(/\.git$/i, ""));
}

function protectedGithubVault(safeStorage) {
  function check() {
    if (!safeStorage?.isEncryptionAvailable() ||
        (process.platform === "linux" && ["basic_text", "unknown"].includes(safeStorage.getSelectedStorageBackend?.()))) {
      throw issue("secure_storage_unavailable");
    }
  }
  check();
  return {
    seal(token) { check(); return safeStorage.encryptString(token); },
    open(bytes) { check(); return safeStorage.decryptString(bytes); },
  };
}

class GithubCredentials {
  constructor(file, vault) {
    if (!path.isAbsolute(file ?? "") || typeof vault?.seal !== "function" || typeof vault?.open !== "function") {
      throw issue("secure_storage_unavailable");
    }
    this.vault = vault;
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    for (const entry of [file, file + "-wal", file + "-shm"]) {
      const state = fs.lstatSync(entry, { throwIfNoEntry: false });
      if (state && (!state.isFile() || state.isSymbolicLink() || state.nlink !== 1)) throw issue("secure_storage_unavailable");
    }
    this.db = new DatabaseSync(file);
    try {
      this.db.exec(`PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS github_credentials (
          cwd TEXT NOT NULL, owner TEXT NOT NULL, repo TEXT NOT NULL, revision INTEGER NOT NULL,
          operations TEXT NOT NULL, sealed BLOB, PRIMARY KEY(cwd,owner,repo));`);
    } catch (error) { this.db.close(); throw error; }
  }

  close() { this.db.close(); }

  configure({ cwd, owner, repo, token, operations }) {
    if (!path.isAbsolute(cwd ?? "") || typeof token !== "string" || !TOKEN.test(token) || !Array.isArray(operations) ||
        !operations.length || operations.length > OPERATIONS.size || operations.some((item) => !OPERATIONS.has(item))) throw issue("credential_invalid");
    const target = slug(owner, repo);
    const protectedBytes = this.vault.seal(token);
    if (!Buffer.isBuffer(protectedBytes) || protectedBytes.length > 8192 || !protectedBytes.length || protectedBytes.includes(token)) {
      throw issue("secure_storage_unavailable");
    }
    this.db.prepare(`INSERT INTO github_credentials VALUES(?,?,?,1,?,?)
      ON CONFLICT(cwd,owner,repo) DO UPDATE SET revision=revision+1,operations=excluded.operations,sealed=excluded.sealed`)
      .run(pathKey(cwd), target.owner, target.repo, JSON.stringify([...new Set(operations)].sort()), protectedBytes);
  }

  revoke({ cwd, owner, repo }) {
    const target = slug(owner, repo);
    this.db.prepare("UPDATE github_credentials SET revision=revision+1,operations='[]',sealed=NULL WHERE cwd=? AND owner=? AND repo=?")
      .run(pathKey(cwd), target.owner, target.repo);
  }

  allowed(cwd, target, operation) {
    const row = this.db.prepare("SELECT * FROM github_credentials WHERE cwd=? AND owner=? AND repo=?")
      .get(pathKey(cwd), target.owner, target.repo);
    if (!row?.sealed || !JSON.parse(row.operations).includes(operation)) throw issue("github_operation_not_configured");
    return row;
  }

  revision(cwd, target, operation) { return this.allowed(cwd, target, operation).revision; }

  token(cwd, target, operation, revision) {
    const row = this.allowed(cwd, target, operation);
    if (revision !== row.revision) throw issue("credential_changed");
    const token = this.vault.open(Buffer.from(row.sealed));
    if (typeof token !== "string" || !TOKEN.test(token)) throw issue("credential_invalid");
    return token;
  }

  headerForPush({ cwd, destination }) {
    let target;
    try { target = githubRepository(destination); }
    catch { return undefined; }
    const revision = this.revision(cwd, target, "push");
    const token = this.token(cwd, target, "push", revision);
    return "Basic " + Buffer.from("x-access-token:" + token, "utf8").toString("base64");
  }
}

module.exports = { GithubCredentials, githubRepository, protectedGithubVault };
