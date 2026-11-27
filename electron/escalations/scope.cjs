"use strict";

const { createHash } = require("node:crypto");
const os = require("node:os");
const path = require("node:path");
const { directStat, portableSegment, protectedName, readSource } = require("../ecosystem/source-files.cjs");
const { isInside, pathKey } = require("../workspace/workspace-paths.cjs");

const MAX_FILE = 256 * 1024;
const SHA = /^[a-f0-9]{64}$/;
const SESSION = /^[a-zA-Z0-9_.-]{1,128}$/;
const MODES = new Set(["manual", "accept-edits", "plan", "auto", "bypass"]);
const PROTECTED_NAME = /^(?:\.(?:beichen|chatgpt|ssh|pi|agents|svn|hg|gnupg|aws|azure|kube|npmrc|netrc)|archived_sessions|thread_history|credentials(?:\.json)?|auth\.json|id_(?:rsa|ed25519|ecdsa)(?:\.pub)?)$/i;
const NON_CONTENT = /\.(?:exe|dll|msi|sys|scr|lnk|reg|bat|cmd|ps1|psm1|vbs|com)$/i;

function issue(code) { return Object.assign(new Error("escalation_" + code), { code: "escalation_" + code }); }
function sha(bytes) { return createHash("sha256").update(bytes).digest("hex"); }

function exactFields(input, keys) {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
    Object.keys(input).length !== keys.length || keys.some((key) => !Object.hasOwn(input, key))) throw issue("request_invalid");
  return input;
}

function localPath(value) {
  if (typeof value !== "string" || !value.isWellFormed() || value.length > 4096 || !path.isAbsolute(value) ||
      /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(value) ||
      (process.platform === "win32" && !/^[a-z]:[\\/]/i.test(value))) throw issue("path_invalid");
  const parsed = path.parse(value);
  const parts = value.slice(parsed.root.length).replaceAll("\\", "/").split("/");
  if (parts.some((part) => !portableSegment(part) || part === "." || part === "..")) throw issue("path_invalid");
  return path.resolve(value);
}

function inPath(root, file) {
  return pathKey(root) === pathKey(file) || isInside(root, file);
}

function systemRoots() {
  if (process.platform === "win32") return [
    process.env.SystemRoot, process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.ProgramData,
    process.env.APPDATA, path.join(os.homedir(), "Documents", "PowerShell"), path.join(os.homedir(), "Documents", "WindowsPowerShell"),
  ].filter((entry) => typeof entry === "string" && path.isAbsolute(entry));
  return ["/etc", "/private/etc", "/dev", "/proc", "/sys", "/usr", "/bin", "/sbin", "/System", "/boot"];
}

function policyRoots(input) {
  if (!Array.isArray(input) || input.some((entry) => typeof entry !== "string" || !path.isAbsolute(entry))) throw issue("protected_roots_invalid");
  return [...systemRoots(), ...input].map((entry) => path.resolve(entry));
}

function protectedPath(file, roots) {
  if (pathKey(file) === pathKey(os.homedir()) || roots.some((root) => inPath(root, file)) ||
    path.relative(path.parse(file).root, file).split(path.sep).some((part) => protectedName(part) || PROTECTED_NAME.test(part))) {
    throw issue("path_protected");
  }
}

function identity(info) { return [info.dev, info.ino].join(":"); }
function version(info) { return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs, info.mode].join(":"); }

async function checked(location, kind) {
  try { return await directStat(location, kind); }
  catch { throw issue("path_unavailable"); }
}

async function scopeSnapshot(raw, roots) {
  if (typeof raw?.sessionId !== "string" || !SESSION.test(raw.sessionId) || !Number.isSafeInteger(raw?.generation) ||
      raw.generation < 0 || !MODES.has(raw?.mode)) throw issue("scope_unavailable");
  const projectRoot = localPath(raw.projectRoot);
  const workspaceRoot = localPath(raw.workspaceRoot);
  const cwd = localPath(raw.cwd);
  protectedPath(projectRoot, roots);
  // Managed checkouts may live in application storage. Only their producer's
  // authoritative registration can supply this path to the service.
  if (!inPath(workspaceRoot, cwd)) throw issue("scope_unavailable");
  const [project, workspace] = await Promise.all([checked(projectRoot, "directory"), checked(workspaceRoot, "directory"), checked(cwd, "directory")]);
  const projectKey = sha(JSON.stringify([pathKey(projectRoot), identity(project)]));
  return { projectRoot, workspaceRoot, cwd, projectKey, sessionId: raw.sessionId, generation: raw.generation, mode: raw.mode,
    stamp: sha(JSON.stringify([projectKey, pathKey(workspaceRoot), identity(workspace), pathKey(cwd), raw.sessionId, raw.generation, raw.mode])) };
}

function request(input) {
  if (input?.action === "read") {
    const { file } = exactFields(input, ["action", "file"]);
    return { action: "read", file: localPath(file) };
  }
  if (input?.action !== "update") throw issue("request_invalid");
  const { file, expectedSha, data } = exactFields(input, ["action", "file", "expectedSha", "data"]);
  if (typeof expectedSha !== "string" || !SHA.test(expectedSha) || typeof data !== "string" ||
      data.length > Math.ceil(MAX_FILE / 3) * 4 || !/^[a-zA-Z0-9+/]*={0,2}$/.test(data)) throw issue("request_invalid");
  const bytes = Buffer.from(data, "base64");
  if (bytes.toString("base64") !== data || bytes.length > MAX_FILE) throw issue("request_invalid");
  return { action: "update", file: localPath(file), expectedSha, expectedAfter: sha(bytes), bytes };
}

async function targetSnapshot(scope, request, roots) {
  if (request.action === "update" && scope.mode === "plan") throw issue("plan_read_only");
  const file = request.file;
  protectedPath(file, roots);
  if (inPath(scope.workspaceRoot, file) || file === scope.projectRoot ||
      (request.action === "update" && (NON_CONTENT.test(file) || path.basename(file).startsWith(".")))) throw issue("path_unavailable");
  const parent = path.dirname(file);
  const [info, dir] = await Promise.all([checked(file, "file"), checked(parent, "directory")]);
  if (info.size > BigInt(MAX_FILE)) throw issue("file_limit");
  return { file, parent, capabilityKey: sha(JSON.stringify([pathKey(file), identity(dir)])), parentIdentity: identity(dir), identity: identity(info),
    version: version(info), size: Number(info.size) };
}

async function readApproved(scope, request, approved, roots) {
  const before = await targetSnapshot(scope, request, roots);
  if (before.version !== approved.version || before.capabilityKey !== approved.capabilityKey) throw issue("file_changed");
  const source = await readSource(approved.file, MAX_FILE);
  const after = await targetSnapshot(scope, request, roots);
  if (!source || after.version !== before.version || after.capabilityKey !== before.capabilityKey) throw issue("file_changed");
  return { bytes: source.bytes, sha: sha(source.bytes) };
}

function diagnostic(error) {
  return /^escalation_[a-z_]{1,56}$/.test(error?.code ?? "") ? error.code : "escalation_unavailable";
}

module.exports = { issue, sha, localPath, policyRoots, protectedPath, scopeSnapshot, request, targetSnapshot, readApproved,
  diagnostic, exactFields, MAX_FILE };
