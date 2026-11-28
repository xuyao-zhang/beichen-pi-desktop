"use strict";

const fs = require("node:fs/promises");
const { constants } = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { directStat, readDirectory, readSource, samePath } = require("../ecosystem/source-files.cjs");
const { isInside, pathKey } = require("../workspace/workspace-paths.cjs");
const { issue, sha, safeSegment, skillName, resourcePath, endsAtHeader, manifest, snapshot, isRoleResource, exactText,
  MAX_HEADER, MAX_FILE, MAX_FILES, MAX_SKILL, MAX_RESOURCE_TEXT } = require("./format.cjs");

const SOURCES = [["agents", ".agents/skills"], ["claude", ".claude/skills"]];
const MAX_DIRECTORIES = 20;
const MAX_PROJECT_SKILLS = 96;
const MAX_DIRECTORY_ITEMS = 128;
const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

function privateRoot(value) {
  return pathKey(value) === pathKey(os.homedir()) || pathKey(value) === pathKey(path.parse(value).root) ||
    path.relative(path.parse(value).root, value).split(path.sep).some((part) => !safeSegment(part));
}

async function projectScope(input) {
  const { root, cwd } = input ?? {};
  if (![root, cwd].every((value) => typeof value === "string" && value.length <= 4096 && path.isAbsolute(value) &&
      !/[\u0000-\u001f]/u.test(value) && (process.platform !== "win32" || /^[a-z]:[\\/]/i.test(value)))) throw issue("scope_unavailable");
  const project = path.resolve(root);
  const current = path.resolve(cwd);
  if (privateRoot(project) || privateRoot(current) || (!samePath(project, current) && !isInside(project, current))) throw issue("scope_unavailable");
  try {
    const [info] = await Promise.all([directStat(project, "directory"), directStat(current, "directory")]);
    return { root: project, cwd: current, key: sha(JSON.stringify([pathKey(project), info.dev.toString(), info.ino.toString()])) };
  } catch { throw issue("scope_unavailable"); }
}

function fileVersion(stat) { return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs, stat.mode].join(":"); }

async function prefix(file) {
  const expected = await directStat(file, "file", true);
  if (!expected) return undefined;
  if (expected.size > BigInt(MAX_FILE)) throw issue("manifest_limit");
  const version = fileVersion(expected);
  const handle = await fs.open(file, READ_FLAGS);
  try {
    if (fileVersion(await handle.stat({ bigint: true })) !== version) throw issue("source_changed");
    const buffer = Buffer.alloc(Math.min(MAX_HEADER, Number(expected.size)));
    let found;
    let offset = 0;
    while (offset < buffer.length && !found) {
      const { bytesRead } = await handle.read(buffer, offset, Math.min(512, buffer.length - offset), offset);
      if (!bytesRead) break;
      offset += bytesRead;
      found = endsAtHeader(buffer.subarray(0, offset), offset === Number(expected.size));
    }
    if (fileVersion(await directStat(file, "file")) !== version) throw issue("source_changed");
    if (!found) throw issue("manifest_invalid");
    return { version, bytes: buffer.subarray(0, found.bodyAt), size: Number(expected.size) };
  } finally {
    await handle.close();
  }
}

function diagnostic(error) {
  return /^(?:skill_[a-z_]{1,48}|linked_source|source_too_large|source_changed|unsupported_source)$/.test(error?.code ?? "") ?
    error.code : "skill_unavailable";
}

async function discoverProject(scope) {
  const items = [];
  const problems = [];
  let checked = 0;
  let current = scope.cwd;
  for (let depth = 0; depth < MAX_DIRECTORIES; depth++) {
    for (const [kind, relative] of SOURCES) {
      const sourceDir = path.join(current, relative);
      const origin = path.relative(scope.root, sourceDir).split(path.sep).join("/");
      try {
        const folders = await readDirectory(sourceDir, MAX_DIRECTORY_ITEMS);
        for (const name of folders.filter(skillName)) {
          if (++checked > 2 * MAX_PROJECT_SKILLS || items.length >= MAX_PROJECT_SKILLS) {
            problems.push({ source: origin, code: "skill_catalog_limit" });
            return { items, problems };
          }
          const directory = path.join(sourceDir, name);
          const source = origin + "/" + name;
          try {
            if (!await directStat(directory, "directory", true)) continue;
            const header = await prefix(path.join(directory, "SKILL.md"));
            if (!header) continue;
            const metadata = await manifest(header.bytes, name, { headerOnly: true });
            const version = sha(header.version + "\0" + sha(header.bytes));
            items.push({ directory, stamp: header.version, public: { ...metadata, id: sha(JSON.stringify([scope.key, source])),
              version, kind, source, bytes: header.size } });
          } catch (error) { problems.push({ source, code: diagnostic(error) }); }
        }
      } catch (error) { problems.push({ source: origin, code: diagnostic(error) }); }
    }
    if (samePath(scope.root, current)) return { items, problems };
    current = path.dirname(current);
  }
  problems.push({ source: ".", code: "skill_catalog_depth" });
  return { items, problems };
}

async function walkFiles(root, starts) {
  const found = new Map();
  let count = 0;
  async function go(relative, required) {
    resourcePath(relative || "SKILL.md");
    if (++count > MAX_FILES) throw issue("pack_limit");
    const file = path.join(root, relative);
    const info = await fs.lstat(file, { bigint: true }).catch((error) => {
      if (error.code === "ENOENT" && !required) return undefined;
      throw error;
    });
    if (!info) return;
    if (info.isDirectory()) {
      for (const name of await readDirectory(file, MAX_FILES)) await go(relative ? relative + "/" + name : name, true);
    } else if (info.isFile()) {
      const actual = await directStat(file, "file");
      if (relative) found.set(relative, { stamp: fileVersion(actual), size: Number(actual.size), executable: Boolean(actual.mode & 0o111n) });
    } else throw issue("resource_path_invalid");
  }
  for (const entry of starts) await go(entry, entry === "");
  return found;
}

async function readPinned(file, expected, limit) {
  const matches = async () => fileVersion(await directStat(file, "file")) === expected;
  if (!await matches()) throw issue("source_changed");
  const contents = await readSource(file, limit);
  if (!contents || !await matches()) throw issue("source_changed");
  return contents;
}

async function captureProject(candidate) {
  const { directory, stamp, public: descriptor } = candidate;
  const files = await walkFiles(directory, [""]);
  if (files.get("SKILL.md")?.stamp !== stamp || files.size === 0) throw issue("source_changed");
  const selected = [];
  let total = 0;
  for (const [relative, file] of files) {
    total += file.size;
    if (total > MAX_SKILL || file.size > MAX_FILE) throw issue("pack_limit");
    const { bytes, executable } = await readPinned(path.join(directory, relative), file.stamp, MAX_FILE);
    selected.push({ path: relative, executable, data: bytes.toString("base64") });
  }
  const latest = await walkFiles(directory, [""]);
  if (latest.size !== files.size || [...latest].some(([relative, file]) => files.get(relative)?.stamp !== file.stamp)) throw issue("source_changed");
  return snapshot(descriptor.name, selected);
}

async function projectRole(candidate) {
  const { directory, stamp, public: descriptor } = candidate;
  const file = path.join(directory, "SKILL.md");
  const { bytes } = await readPinned(file, stamp, MAX_FILE);
  const selected = await manifest(bytes, descriptor.name);
  const assets = await walkFiles(directory, ["references", "assets"]);
  const allowed = [...assets].filter(([file, value]) => isRoleResource(file) && value.size <= MAX_RESOURCE_TEXT);
  const byPath = new Map(allowed);
  return { body: selected.body, resources: [...byPath.keys()], async assertSource() {
    if (fileVersion(await directStat(file, "file")) !== stamp) throw issue("source_changed");
  }, async readResource(relative) {
    const key = resourcePath(relative);
    const pinned = byPath.get(key);
    if (!pinned) throw issue("resource_unavailable");
    const source = await readPinned(path.join(directory, key), pinned.stamp, MAX_RESOURCE_TEXT);
    return exactText(source.bytes);
  } };
}

module.exports = { projectScope, discoverProject, captureProject, projectRole, diagnostic };
