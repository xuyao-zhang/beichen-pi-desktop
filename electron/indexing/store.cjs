"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { BUSY_TIMEOUT_MS, beginImmediate } = require("./sqlite-busy.cjs");

class WorkspaceIndexStore {
  constructor(file) {
    if (!path.isAbsolute(file)) throw new Error("index_storage_unavailable");
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    for (const candidate of [file, file + "-wal", file + "-shm"]) {
      const stat = fs.lstatSync(candidate, { throwIfNoEntry: false });
      if (stat && (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1)) throw new Error("index_storage_unavailable");
    }
    this.db = new DatabaseSync(file);
    try {
      this.db.exec(`PRAGMA busy_timeout=${BUSY_TIMEOUT_MS}; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;`);
      const version = this.db.prepare("PRAGMA user_version").get().user_version;
      if (version > 1) throw new Error("index_storage_version");
      this.db.exec(
        "CREATE TABLE IF NOT EXISTS index_projects (root TEXT PRIMARY KEY, updated_at INTEGER NOT NULL);" +
        "CREATE TABLE IF NOT EXISTS index_files (root TEXT NOT NULL REFERENCES index_projects(root), key TEXT NOT NULL," +
        " path TEXT NOT NULL, kind TEXT NOT NULL, stamp TEXT NOT NULL, bytes INTEGER NOT NULL, language TEXT," +
        " PRIMARY KEY(root,key));" +
        "CREATE TABLE IF NOT EXISTS index_symbols (root TEXT NOT NULL, path_key TEXT NOT NULL, name TEXT NOT NULL," +
        " kind TEXT NOT NULL, line INTEGER NOT NULL, column INTEGER NOT NULL," +
        " FOREIGN KEY(root,path_key) REFERENCES index_files(root,key) ON DELETE CASCADE);" +
        "CREATE INDEX IF NOT EXISTS index_symbols_file ON index_symbols(root,path_key);" +
        "PRAGMA user_version=1;",
      );
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  files(root) {
    return this.db.prepare("SELECT key,path,kind,stamp,bytes,language FROM index_files WHERE root=? ORDER BY key").all(root);
  }

  symbols(root, limit) {
    return this.db.prepare("SELECT f.path,s.name,s.kind,s.line,s.column FROM index_symbols s JOIN index_files f ON" +
      " f.root=s.root AND f.key=s.path_key WHERE s.root=? ORDER BY s.path_key,s.line,s.column LIMIT ?").all(root, limit);
  }

  apply(root, changes, removals) {
    beginImmediate(this.db);
    try {
      this.db.prepare("INSERT INTO index_projects(root,updated_at) VALUES(?,?) ON CONFLICT(root) DO UPDATE SET updated_at=excluded.updated_at")
        .run(root, Date.now());
      const removeFile = this.db.prepare("DELETE FROM index_files WHERE root=? AND key=?");
      const upsert = this.db.prepare("INSERT INTO index_files(root,key,path,kind,stamp,bytes,language) VALUES(?,?,?,?,?,?,?)" +
        " ON CONFLICT(root,key) DO UPDATE SET path=excluded.path,kind=excluded.kind,stamp=excluded.stamp,bytes=excluded.bytes,language=excluded.language");
      const clearSymbols = this.db.prepare("DELETE FROM index_symbols WHERE root=? AND path_key=?");
      const addSymbol = this.db.prepare("INSERT INTO index_symbols(root,path_key,name,kind,line,column) VALUES(?,?,?,?,?,?)");
      for (const key of removals) removeFile.run(root, key);
      for (const entry of changes) {
        upsert.run(root, entry.key, entry.path, entry.kind, entry.stamp, entry.bytes, entry.language ?? null);
        clearSymbols.run(root, entry.key);
        for (const symbol of entry.symbols ?? []) addSymbol.run(root, entry.key, symbol.name, symbol.kind, symbol.line, symbol.column);
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  close() { this.db.close(); }
}

module.exports = { WorkspaceIndexStore };
