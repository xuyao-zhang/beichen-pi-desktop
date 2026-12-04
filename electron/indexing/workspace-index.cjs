"use strict";

const { watch } = require("node:fs");
const path = require("node:path");
const { pathsEqual, isPathInside } = require("../runtime-utils.cjs");
const { validSessionId } = require("../workbench/sessions.cjs");
const { inventory, findRepository, branches, indexPath, pathKey, canonicalRoot, inspectPath, readIndexText } = require("./inventory.cjs");
const { declarations, languageFor, CONFIG_FILES, MAX_SOURCE_BYTES, MAX_SEMANTIC_FILES, MAX_SEMANTIC_BYTES, languageService, positions } = require("./typescript.cjs");
const { polyglotLanguageFor, extractPolyglotSymbols } = require("./polyglot.cjs");
const { verifyRipgrep, searchText } = require("./search-text.cjs");
const { WorkspaceIndexStore } = require("./store.cjs");
const { rank } = require("./ranking.cjs");

const KINDS = ["file", "directory", "symbol", "branch", "session"];
const MAX_SYMBOLS = 120_000;
const MAX_RECENT_PROJECTS = 3;
const MAX_PENDING = 384;
const MAX_LOCATIONS = 200;

function symbolLanguageFor(filename) {
  return languageFor(filename) ?? polyglotLanguageFor(filename);
}

function extractFileSymbols(filename, content) {
  if (languageFor(filename)) return declarations(filename, content);
  return extractPolyglotSymbols(filename, content);
}

function includesScope(key, scopes) {
  return !scopes?.length || scopes.some((scope) => key === pathKey(scope) || key.startsWith(pathKey(scope) + "/"));
}

function toItem(item, match = item.label) {
  return { item, label: item.label, match };
}

function fileCandidate(record) {
  return toItem({ kind: record.kind, path: record.path, label: path.posix.basename(record.path) }, record.path);
}

function symbolCandidate(symbol) {
  return toItem({ kind: "symbol", label: symbol.name, symbolKind: symbol.kind, path: symbol.path, line: symbol.line, column: symbol.column },
    symbol.name + " " + symbol.path);
}

function sessionCandidates(items, root) {
  if (!Array.isArray(items)) return [];
  return items.slice(0, 300).flatMap((item) => {
    const cwd = item?.cwd ?? item?.projectRoot;
    if (!pathsEqual(cwd, root) || !validSessionId(item.id) ||
      typeof item.title !== "string" || !item.title.trim() || item.title.length > 300) return [];
    return [toItem({ kind: "session", sessionId: item.id, label: item.title, updatedAt: Number.isSafeInteger(item.updatedAt) ? item.updatedAt : undefined })];
  });
}

function referenceIdentity(item) {
  switch (item?.kind) {
    case "file":
    case "directory":
      return JSON.stringify([item.kind, pathKey(indexPath(item.path) ?? "")]);
    case "symbol":
      return JSON.stringify([item.kind, pathKey(indexPath(item.path) ?? ""), item.label, item.line, item.column]);
    case "branch":
      return JSON.stringify([item.kind, item.ref, item.commit]);
    case "session":
      return JSON.stringify([item.kind, item.sessionId]);
    default:
      throw new Error("index_reference_invalid");
  }
}

function searchInput(input) {
  const query = input?.query ?? "";
  const kinds = input?.kinds ?? KINDS;
  const limit = input?.limit ?? 36;
  if (typeof query !== "string" || query.length > 150 || !Array.isArray(kinds) || kinds.length > KINDS.length ||
    !kinds.length || kinds.some((item) => !KINDS.includes(item)) || !Number.isInteger(limit) || limit < 1 || limit > 80) {
    throw new Error("index_query_invalid");
  }
  return { needle: query.trim().toLowerCase(), allowed: new Set(kinds), limit };
}

class ProjectIndex {
  constructor({ root, store, notify, pollMs }) {
    this.root = root;
    this.store = store;
    this.notify = notify;
    this.pollMs = pollMs;
    this.files = new Map(store.files(root).map((entry) => [entry.key, entry]));
    this.pending = new Set();
    this.controller = new AbortController();
    this.generation = 0;
    this.fullRequested = false;
    this.stats = { found: this.files.size, reused: 0, parsed: 0, changed: 0, removed: 0, truncated: false };
    this.refs = [];
    this.refChecked = 0;
  }

  async initialize() {
    this.repository = await findRepository(this.root, this.controller.signal);
    this.controller.signal.throwIfAborted();
    try {
      this.watcher = watch(this.root, { recursive: true, persistent: false }, (_event, filename) => {
        if (!filename || /(?:^|[\\/])\.(?:gitignore|ignore)$/.test(filename) || /^(?:\.git)(?:[\\/](?:HEAD|index|packed-refs|refs[\\/]))?$/.test(filename)) {
          this.requestFull();
        } else {
          const relative = indexPath(filename);
          if (relative) {
            if (!this.fullRequested) {
              this.pending.add(relative);
              if (this.pending.size > MAX_PENDING) {
                this.pending.clear();
                this.fullRequested = true;
              }
            }
            this.wake();
          }
        }
      });
      this.watcher.on("error", () => {
        this.watcher.close();
        this.watcher = undefined;
        this.requestFull();
      });
    } catch {
      this.watcher = undefined;
    }
    this.fullRequested = true;
    await this.flush();
    this.controller.signal.throwIfAborted();
    this.timer = setInterval(() => this.requestFull(), this.pollMs);
    this.timer.unref();
    return this;
  }

  requestFull() {
    this.fullRequested = true;
    this.wake();
  }

  wake() {
    if (this.controller.signal.aborted || this.debounce) return;
    this.debounce = setTimeout(() => {
      this.debounce = undefined;
      void this.flush().catch(() => {});
    }, 100);
    this.debounce.unref();
  }

  flush() {
    if (this.scanning) return this.scanning;
    if (this.controller.signal.aborted) return Promise.reject(new Error("index_closed"));
    if (!this.fullRequested && !this.pending.size) return Promise.resolve(this.stats);
    clearTimeout(this.debounce);
    this.debounce = undefined;
    const scopes = this.fullRequested ? undefined : [...this.pending];
    this.fullRequested = false;
    this.pending.clear();
    this.scanning = this.reconcile(scopes).catch((error) => {
      this.issue = /^(?:index_)[a-z_]+$/.test(error?.message ?? "") ? error.message : "index_refresh_failed";
      this.changed();
      throw error;
    }).finally(() => {
      this.scanning = undefined;
      if (this.fullRequested || this.pending.size) this.wake();
    });
    return this.scanning;
  }

  async reconcile(scopes) {
    const signal = this.controller.signal;
    const observed = await inventory(this.root, this.repository, scopes, signal);
    const records = new Map();
    const changes = [];
    let reused = 0;
    let parsed = 0;
    for (const file of observed.files) {
      const previous = this.files.get(file.key);
      const language = symbolLanguageFor(file.path);
      if (previous?.stamp === file.stamp && previous.path === file.path && (previous.language ?? undefined) === language) {
        records.set(file.key, previous);
        reused++;
        continue;
      }
      let symbols = [];
      if (language) {
        const content = await readIndexText(this.root, file, MAX_SOURCE_BYTES, signal);
        if (content !== undefined) {
          symbols = extractFileSymbols(file.path, content);
          parsed++;
        }
      }
      const entry = { kind: "file", path: file.path, key: file.key, stamp: file.stamp, bytes: file.size, language, symbols };
      const { symbols: _symbols, ...metadata } = entry;
      records.set(file.key, metadata);
      changes.push(entry);
    }
    for (const directory of observed.directories) {
      const key = pathKey(directory);
      const previous = this.files.get(key);
      if (previous?.kind === "directory" && previous.path === directory) {
        records.set(key, previous);
        continue;
      }
      const entry = { kind: "directory", path: directory, key, stamp: "directory", bytes: 0 };
      changes.push(entry);
      records.set(key, entry);
    }
    const removals = [];
    for (const [key, previous] of this.files) {
      if (!includesScope(key, scopes)) records.set(key, previous);
      else if (!records.has(key)) removals.push(key);
    }

    signal.throwIfAborted();
    if (changes.length || removals.length || this.generation === 0) {
      this.store.apply(this.root, changes, removals);
      this.files = records;
      this.generation++;
      this.cachedCandidates = undefined;
      this.semantic?.cache.service.dispose();
      this.semantic = undefined;
    }
    this.issue = undefined;
    this.stats = { found: records.size, reused, parsed, changed: changes.length, removed: removals.length, truncated: observed.truncated };
    if (!scopes) {
      await this.refreshBranches().catch(() => {});
    }
    this.changed();
    return this.stats;
  }

  changed() {
    try { this.notify(this.root); } catch { /* The renderer is not required for indexing. */ }
  }

  refreshBranches() {
    if (this.refLoading) return this.refLoading;
    if (Date.now() - this.refChecked < 2000) return Promise.resolve(this.refs);
    return this.refLoading = branches(this.root, this.repository, this.controller.signal).then((refs) => {
      this.refs = refs.map(({ name, ref, commit }) => toItem({ kind: "branch", label: name, ref, commit }, ref));
      this.refChecked = Date.now();
      return this.refs;
    }).finally(() => { this.refLoading = undefined; });
  }

  candidates() {
    if (this.cachedCandidates) return this.cachedCandidates;
    const byPath = new Map();
    for (const record of this.files.values()) {
      byPath.set(record.key, fileCandidate(record));
      let directory = path.posix.dirname(record.path);
      while (directory !== "." && !byPath.has(pathKey(directory))) {
        byPath.set(pathKey(directory), fileCandidate({ kind: "directory", path: directory }));
        directory = path.posix.dirname(directory);
      }
    }
    const symbols = this.store.symbols(this.root, MAX_SYMBOLS + 1);
    this.symbolsTruncated = symbols.length > MAX_SYMBOLS;
    this.cachedCandidates = [...byPath.values(), ...symbols.slice(0, MAX_SYMBOLS).map(symbolCandidate)];
    return this.cachedCandidates;
  }

  async search(input, sessions) {
    const { needle, allowed, limit } = searchInput(input);
    if (this.pending.size || this.fullRequested) await this.flush();
    let extra = [];
    if (allowed.has("branch")) extra = await this.refreshBranches().catch(() => this.refs);
    if (allowed.has("session")) extra = [...extra, ...sessionCandidates(sessions, this.root)];
    const candidates = this.candidates();
    const shortlist = rank([...candidates, ...extra], needle, allowed, limit * 2);
    const hits = [];
    for (const item of shortlist) {
      if (item.path) {
        const confirmed = await inspectPath(this.root, item.path, item.kind === "directory");
        if (!confirmed || confirmed.stat.isDirectory() !== (item.kind === "directory")) continue;
        if (item.kind === "symbol" && this.files.get(confirmed.key)?.stamp !== confirmed.stamp) {
          this.pending.add(confirmed.path);
          this.wake();
          continue;
        }
      }
      hits.push(item);
      if (hits.length === limit) break;
    }
    return { hits, generation: this.generation, truncated: this.stats.truncated || (allowed.has("symbol") && this.symbolsTruncated) };
  }

  async resolveReferences(input, sessions) {
    const targets = input?.targets;
    if (!Array.isArray(targets) || targets.length === 0 || targets.length > 48) throw new Error("index_reference_invalid");
    const wanted = targets.map(referenceIdentity);
    if (this.pending.size || this.fullRequested) await this.flush();
    const gitReferences = targets.some((item) => item.kind === "branch")
      ? (await branches(this.root, this.repository, this.controller.signal)).map(({ name, ref, commit }) =>
        toItem({ kind: "branch", label: name, ref, commit }, ref)) : [];
    const candidates = [...this.candidates(), ...gitReferences, ...sessionCandidates(sessions, this.root)];
    const available = new Map(candidates.map(({ item }) => [referenceIdentity(item), item]));
    return Promise.all(wanted.map(async (identity) => {
      const current = available.get(identity);
      if (!current) throw new Error("index_reference_changed");
      if (current.path) {
        const inspected = await inspectPath(this.root, current.path, current.kind === "directory");
        if (!inspected || inspected.stat.isDirectory() !== (current.kind === "directory") ||
          (current.kind === "symbol" && this.files.get(inspected.key)?.stamp !== inspected.stamp)) {
          throw new Error("index_reference_changed");
        }
      }
      return current;
    }));
  }

  async loadSemantic(file) {
    const generation = this.generation;
    const key = path.posix.dirname(file);
    if (this.semantic?.key === key) return this.semantic.cache;
    this.semantic?.cache.service.dispose();
    this.semantic = undefined;
    const candidates = [...this.files.values()].filter((entry) => entry.kind === "file" &&
      (languageFor(entry.path) || CONFIG_FILES.test(path.posix.basename(entry.path))) && entry.bytes <= MAX_SOURCE_BYTES);
    if (candidates.length > MAX_SEMANTIC_FILES || candidates.reduce((total, entry) => total + entry.bytes, 0) > MAX_SEMANTIC_BYTES) {
      throw new Error("index_semantic_capacity");
    }
    const signal = this.controller.signal;
    const files = [];
    for (let index = 0; index < candidates.length; index += 12) {
      const prepared = await Promise.all(candidates.slice(index, index + 12).map(async (entry) => {
        const current = await inspectPath(this.root, entry.path);
        if (!current) return undefined;
        const content = await readIndexText(this.root, current, MAX_SOURCE_BYTES, signal);
        return content === undefined ? undefined : { ...entry, content, stamp: current.stamp };
      }));
      files.push(...prepared.filter(Boolean));
    }
    signal.throwIfAborted();
    if (generation !== this.generation) throw new Error("index_snapshot_changed");
    const cache = languageService(this.root, files, file);
    this.semantic = { key, cache };
    return cache;
  }

  locations(input, action) {
    const previous = this.semanticTail ?? Promise.resolve();
    const work = previous.catch(() => {}).then(() => this.resolveLocations(input, action));
    this.semanticTail = work;
    return work.finally(() => { if (this.semanticTail === work) this.semanticTail = undefined; });
  }

  async resolveLocations(input, action) {
    this.controller.signal.throwIfAborted();
    const selected = indexPath(input?.path);
    if (!selected || !languageFor(selected)) throw new Error("index_language_unavailable");
    if (!Number.isInteger(input.line) || !Number.isInteger(input.column) || input.line < 1 || input.column < 1) {
      throw new Error("index_location_invalid");
    }
    if (this.scanning) await this.scanning;
    if (this.pending.size || this.fullRequested) await this.flush();
    const actual = await inspectPath(this.root, selected);
    if (!actual || this.files.get(actual.key)?.stamp !== actual.stamp) {
      this.pending.add(selected);
      await this.flush();
    }
    const cache = await this.loadSemantic(selected);
    const resolved = positions(this.root, cache, { ...input, path: selected }, action);
    return { locations: resolved.slice(0, MAX_LOCATIONS), truncated: resolved.length > MAX_LOCATIONS, generation: this.generation };
  }

  status(ripgrep) {
    return { root: this.root, repository: this.repository, generation: this.generation, scanning: Boolean(this.scanning),
      watching: Boolean(this.watcher), ripgrep: Boolean(ripgrep), stats: this.stats, issue: this.issue,
      semanticLanguages: ["typescript", "javascript"] };
  }

  async close() {
    this.controller.abort();
    clearInterval(this.timer);
    clearTimeout(this.debounce);
    this.watcher?.close();
    await this.scanning?.catch(() => {});
    await this.semanticTail?.catch(() => {});
    this.semantic?.cache.service.dispose();
  }
}

class WorkspaceIndex {
  constructor({ databasePath, resolveRipgrep = () => undefined, notify = () => {}, pollMs = 30_000 }) {
    if (!Number.isInteger(pollMs) || pollMs < 500 || pollMs > 300_000) throw new Error("index_options_invalid");
    this.store = new WorkspaceIndexStore(databasePath);
    this.resolveRipgrep = resolveRipgrep;
    this.notify = notify;
    this.pollMs = pollMs;
    this.projects = new Map();
  }

  async project(cwd) {
    if (this.closed) throw new Error("index_closed");
    const root = await canonicalRoot(cwd);
    if (this.closed) throw new Error("index_closed");
    let entry = this.projects.get(root);
    if (entry) {
      this.projects.delete(root);
      this.projects.set(root, entry);
      return entry.ready;
    }
    const instance = new ProjectIndex({ root, store: this.store, notify: this.notify, pollMs: this.pollMs });
    entry = { instance };
    this.projects.set(root, entry);
    entry.ready = instance.initialize().catch(async (error) => {
      if (this.projects.get(root) === entry) this.projects.delete(root);
      await instance.close();
      throw error;
    });
    if (this.projects.size > MAX_RECENT_PROJECTS) {
      const [least, previous] = this.projects.entries().next().value;
      this.projects.delete(least);
      void previous.instance.close();
    }
    return entry.ready;
  }

  async rg(root) {
    const candidate = await this.resolveRipgrep();
    if (typeof candidate !== "string" || !path.isAbsolute(candidate)) return undefined;
    if (isPathInside(root, candidate)) return undefined;
    if (this.ripgrep?.candidate === candidate) return isPathInside(root, this.ripgrep.verified) ? undefined : this.ripgrep.verified;
    const verified = await verifyRipgrep(candidate, root);
    if (verified) this.ripgrep = { candidate, verified };
    return verified;
  }

  async status(cwd) {
    const index = await this.project(cwd);
    return index.status(await this.rg(index.root));
  }
  async search(cwd, input, sessions) { return (await this.project(cwd)).search(input, sessions); }
  async resolveReferences(cwd, input, sessions) { return (await this.project(cwd)).resolveReferences(input, sessions); }
  async definitions(cwd, input) { return (await this.project(cwd)).locations(input, "definitions"); }
  async references(cwd, input) { return (await this.project(cwd)).locations(input, "references"); }
  async text(cwd, input) {
    const index = await this.project(cwd);
    if (index.scanning) await index.scanning;
    if (index.pending.size || index.fullRequested) await index.flush();
    return searchText(index.root, await this.rg(index.root), input, (relative) => index.files.get(pathKey(relative))?.kind === "file",
      index.controller.signal);
  }
  async refresh(cwd) {
    const index = await this.project(cwd);
    if (index.scanning) await index.scanning;
    index.fullRequested = true;
    await index.flush();
    return index.status(await this.rg(index.root));
  }

  close() {
    this.closed = true;
    return this.closing ??= (async () => {
      await Promise.all([...this.projects.values()].map(({ instance }) => instance.close()));
      this.projects.clear();
      this.store.close();
    })();
  }
}

module.exports = { WorkspaceIndex };
