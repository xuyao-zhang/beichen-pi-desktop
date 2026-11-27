"use strict";

const { createHash } = require("node:crypto");
const { portableSegment, protectedName, textFromBytes } = require("../ecosystem/source-files.cjs");

const FORMAT = "beichen-skill-pack-v1";
const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const HEX = /^[a-f0-9]{64}$/;
const TEXT_RESOURCES = /\.(?:md|txt|json|ya?ml|toml|csv|tsv|xml)$/i;
const MAX_HEADER = 12 * 1024;
const MAX_FILE = 4 * 1024 * 1024;
const MAX_SKILL = 16 * 1024 * 1024;
const MAX_PACK = 32 * 1024 * 1024;
const MAX_PACK_BYTES = Math.ceil(MAX_PACK / 3) * 4 + 2 * 1024 * 1024;
const MAX_FILES = 256;
const MAX_SKILLS = 24;
const MAX_ROLE_BODY = 64 * 1024;
const MAX_RESOURCE_TEXT = 32 * 1024;
const BOM = Buffer.from([0xef, 0xbb, 0xbf]);
const DIVIDER = Buffer.from("---");
const exactDecoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function issue(code) { return Object.assign(new Error("skill_" + code), { code: "skill_" + code }); }
function sha(value) { return createHash("sha256").update(value).digest("hex"); }
function compare(left, right) { return left < right ? -1 : left > right ? 1 : 0; }
function exactFields(value, keys) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).length !== keys.length || keys.some((field) => !Object.hasOwn(value, field))) throw issue("request_invalid");
  return value;
}

function skillName(value) { return typeof value === "string" && value.length <= 64 && NAME.test(value); }

function safeSegment(value) {
  return value !== "." && value !== ".." && portableSegment(value) && value.isWellFormed() &&
    !/[\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(value) && !protectedName(value) &&
    !/^(?:\.(?:ssh|pi|agents|beichen|svn|hg|gnupg)|\.npmrc|\.netrc)$/i.test(value);
}

function resourcePath(value) {
  if (typeof value !== "string" || value.length > 480) throw issue("resource_path_invalid");
  const parts = value.split("/");
  if (parts.length > 12 || parts.some((entry) => !safeSegment(entry))) throw issue("resource_path_invalid");
  return value;
}

function isRoleResource(value) { return /^(?:references|assets)\//.test(value) && TEXT_RESOURCES.test(value); }
function exactText(bytes) {
  try { return exactDecoder.decode(bytes); } catch { throw issue("resource_encoding_invalid"); }
}

function endsAtHeader(bytes, complete = false) {
  const begin = bytes.subarray(0, 3).equals(BOM) ? 3 : 0;
  let offset = begin;
  let first = true;
  while (offset < bytes.length) {
    const newline = bytes.indexOf(10, offset);
    if (newline < 0 && !complete) return undefined;
    const end = newline < 0 ? bytes.length : newline;
    const line = bytes.subarray(offset, end > offset && bytes[end - 1] === 13 ? end - 1 : end);
    const divider = line.equals(DIVIDER);
    if (first && !divider) throw issue("manifest_invalid");
    if (!first && divider) return { begin, bodyAt: newline < 0 ? end : end + 1 };
    first = false;
    offset = end + 1;
  }
  return undefined;
}

async function manifest(bytes, folder, { headerOnly = false } = {}) {
  const end = endsAtHeader(bytes.subarray(0, MAX_HEADER), bytes.length <= MAX_HEADER);
  if (!end) throw issue("manifest_invalid");
  let info;
  try {
    const { parseFrontmatter } = await import("@earendil-works/pi-coding-agent");
    info = parseFrontmatter(textFromBytes(bytes.subarray(end.begin, end.bodyAt)) + "\n").frontmatter;
  } catch { throw issue("manifest_invalid"); }
  if (!skillName(info?.name) || info.name !== folder || typeof info.description !== "string" ||
      !info.description.trim() || info.description.length > 1024) throw issue("manifest_invalid");
  const description = [...info.description.replace(/[\s\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]+/gu, " ").trim()].slice(0, 280).join("");
  if (!description) throw issue("manifest_invalid");
  const metadata = { name: info.name, description, modelVisible: info["disable-model-invocation"] !== true,
    userInvocable: info["user-invocable"] !== false };
  if (headerOnly) return metadata;
  const body = bytes.subarray(end.bodyAt);
  if (body.length > MAX_ROLE_BODY) throw issue("body_limit");
  return { ...metadata, body: exactText(body) };
}

function decoded(value) {
  if (typeof value !== "string" || value.length > Math.ceil(MAX_FILE / 3) * 4 ||
      !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) throw issue("resource_bytes_invalid");
  const bytes = Buffer.from(value, "base64");
  if (bytes.length > MAX_FILE || bytes.toString("base64") !== value) throw issue("resource_bytes_invalid");
  return bytes;
}

async function snapshot(name, inputs, expectedHash) {
  if (!skillName(name) || !Array.isArray(inputs) || !inputs.length || inputs.length > MAX_FILES ||
      (expectedHash !== undefined && (typeof expectedHash !== "string" || !HEX.test(expectedHash)))) throw issue("pack_invalid");
  const names = new Map();
  const files = new Set();
  let total = 0;
  let metadata;
  const entries = [];
  for (const entry of inputs) {
    const { path, executable, data, sha256 } = exactFields(entry, expectedHash === undefined ? ["path", "executable", "data"] :
      ["path", "executable", "data", "sha256"]);
    resourcePath(path);
    if (typeof executable !== "boolean") throw issue("pack_invalid");
    const segments = path.split("/");
    for (let index = 1; index <= segments.length; index++) {
      const checked = segments.slice(0, index).join("/");
      const normalized = checked.normalize("NFC").toLowerCase();
      if (names.has(normalized) && names.get(normalized) !== checked) throw issue("resource_collision");
      if (files.has(checked)) throw issue("resource_collision");
      if (index === segments.length && names.has(normalized)) throw issue("resource_collision");
      names.set(normalized, checked);
    }
    files.add(path);
    const bytes = decoded(data);
    total += bytes.length;
    if (total > MAX_SKILL) throw issue("pack_limit");
    const checksum = sha(bytes);
    if (expectedHash !== undefined && checksum !== sha256) throw issue("checksum_mismatch");
    if (path === "SKILL.md") metadata = await manifest(bytes, name, { headerOnly: true });
    entries.push({ path, executable, sha256: checksum, data });
  }
  if (!metadata) throw issue("manifest_invalid");
  entries.sort((left, right) => compare(left.path, right.path));
  const version = sha(JSON.stringify([name, entries.map((file) => [file.path, file.executable, file.sha256])]));
  if (expectedHash !== undefined && expectedHash !== version) throw issue("checksum_mismatch");
  return { name, version, files: entries, metadata, bytes: total };
}

function packRecords(skills) {
  if (!Array.isArray(skills) || !skills.length || skills.length > MAX_SKILLS) throw issue("pack_limit");
  const selected = [...skills].sort((left, right) => compare(left.name, right.name) || compare(left.version, right.version));
  if (new Set(selected.map(({ version }) => version)).size !== selected.length ||
      selected.reduce((total, skill) => total + skill.bytes, 0) > MAX_PACK) throw issue("pack_limit");
  return { format: FORMAT, sha256: sha(JSON.stringify([FORMAT, selected.map(({ version }) => version)])),
    skills: selected.map(({ name, version, files }) => ({ name, version, files })) };
}

function exportPack(skills) {
  const bytes = Buffer.from(JSON.stringify(packRecords(skills)) + "\n");
  if (bytes.length > MAX_PACK_BYTES) throw issue("pack_limit");
  return bytes;
}

async function importPack(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > MAX_PACK_BYTES) throw issue("pack_limit");
  let pack;
  try { pack = JSON.parse(textFromBytes(bytes)); } catch { throw issue("pack_invalid"); }
  const { format, sha256, skills } = exactFields(pack, ["format", "sha256", "skills"]);
  if (format !== FORMAT || typeof sha256 !== "string" || !HEX.test(sha256) ||
      !Array.isArray(skills) || !skills.length || skills.length > MAX_SKILLS) throw issue("pack_invalid");
  const seen = new Set();
  const selected = [];
  let total = 0;
  for (const entry of skills) {
    const { name, version, files } = exactFields(entry, ["name", "version", "files"]);
    if (version === undefined) throw issue("pack_invalid");
    const skill = await snapshot(name, files, version);
    total += skill.bytes;
    if (total > MAX_PACK || seen.has(skill.version)) throw issue("pack_limit");
    seen.add(skill.version);
    selected.push(skill);
  }
  if (packRecords(selected).sha256 !== sha256) throw issue("checksum_mismatch");
  return selected;
}

module.exports = { issue, sha, compare, exactFields, skillName, safeSegment, resourcePath, isRoleResource, exactText, endsAtHeader, manifest,
  snapshot, exportPack, importPack, MAX_HEADER, MAX_FILE, MAX_FILES, MAX_SKILL, MAX_PACK, MAX_PACK_BYTES, MAX_SKILLS, MAX_RESOURCE_TEXT };
