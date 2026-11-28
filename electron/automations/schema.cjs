"use strict";

const path = require("node:path");
const { validSelection } = require("../orchestration/mission-transport.cjs");
const { validateSchedule } = require("./schedule.cjs");

const ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const OBSERVATION = /^[a-z0-9._-]{1,128}$/i;
const PROTECTED = /^(?:\.(?:git|svn|hg|codex|claude|gemini|beichen|env(?:\..*)?)|node_modules)$/i;
const RESERVED_WINDOWS = /^(?:con|prn|aux|nul|com[1-9\u00b9\u00b2\u00b3]|lpt[1-9\u00b9\u00b2\u00b3])(?:\.|$)/i;

function automationId(value) {
  if (typeof value !== "string" || !ID.test(value)) throw new Error("invalid_automation_id");
  return value;
}

function text(value, max, issue) {
  if (typeof value !== "string" || !value.trim() || value.length > max || value.includes("\0")) throw new Error(issue);
  return value.trim();
}

function automationRevision(value) {
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error("invalid_automation_revision");
  return value;
}

function relativeFile(value) {
  if (typeof value !== "string" || value.length > 500) throw new Error("invalid_watch_file");
  const parts = value.replaceAll("\\", "/").split("/");
  if (parts.length > 24 || parts.some((part) => !part || part === "." || part === ".." || PROTECTED.test(part) ||
    RESERVED_WINDOWS.test(part) || /[\x00-\x1f\x7f<>:"|?*]|[. ]$/.test(part))) {
    throw new Error("invalid_watch_file");
  }
  return parts.join("/");
}

function gitReference(value) {
  if (value === "HEAD") return value;
  if (typeof value !== "string" || value.length > 256 || !/^refs\/(?:heads|tags)\/.+/u.test(value) ||
      /[\x00-\x20\x7f~^:?*[\\]|\.\.|@\{/.test(value) ||
      value.split("/").some((part) => !part || part.startsWith(".") || part.endsWith(".") || part.endsWith(".lock"))) {
    throw new Error("invalid_git_ref");
  }
  return value;
}

function definition(input) {
  const title = text(input?.title, 120, "invalid_automation_title");
  const instructions = text(input.instructions, 32_000, "invalid_automation_instructions");
  if (instructions.startsWith("/") || !["executor", "reviewer"].includes(input.role) || !validSelection(input.selection)) {
    throw new Error("invalid_automation_task");
  }
  // r3-missions: command prefixes an Executor runs in its AppContainer sandbox (network blocked) without
  // asking; an unattended run refuses every other command.
  if (input.commands !== undefined && (input.role !== "executor" || !Array.isArray(input.commands) || input.commands.length > 20)) {
    throw new Error("invalid_automation_commands");
  }
  const commands = [...new Set((input.commands ?? []).map((item) => typeof item === "string" ? item.trim() : ""))];
  if (commands.some((item) => !item || item.length > 200 || /[\r\n\0]/.test(item))) throw new Error("invalid_automation_commands");
  const triggers = input.triggers;
  if (!triggers || typeof triggers !== "object" || Array.isArray(triggers)) throw new Error("invalid_automation_triggers");
  const { schedule, gitRef, paths, webhook } = triggers;
  if (paths !== undefined && (!Array.isArray(paths) || paths.length > 16)) throw new Error("invalid_watch_file");
  if (webhook !== undefined && typeof webhook !== "boolean") throw new Error("invalid_webhook_option");
  const watched = new Map();
  for (const entry of paths ?? []) {
    const file = relativeFile(entry);
    watched.set(process.platform === "win32" ? file.toLowerCase() : file, file);
  }
  return {
    title, instructions, role: input.role,
    selection: { provider: input.selection.provider, modelId: input.selection.modelId, thinkingLevel: input.selection.thinkingLevel },
    ...(commands.length ? { commands } : {}),
    triggers: {
      ...(schedule === undefined ? {} : { schedule: validateSchedule(schedule) }),
      ...(gitRef === undefined ? {} : { gitRef: gitReference(gitRef) }),
      ...(watched.size ? { paths: [...watched.values()] } : {}),
      ...(webhook ? { webhook: true } : {}),
    },
  };
}

function rootPath(value) {
  if (typeof value !== "string" || !path.isAbsolute(value) || value === path.parse(value).root) throw new Error("invalid_automation_project");
  return path.normalize(value);
}

module.exports = { automationId, automationRevision, definition, gitReference, relativeFile, rootPath, OBSERVATION };
