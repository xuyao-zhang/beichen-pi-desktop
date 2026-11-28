"use strict";

// The permission mode of one running Pi process.
//
// The desktop is the only writer: it creates one small JSON file per Pi
// process before spawning it and rewrites it atomically whenever the person
// picks another mode or approves a plan. The permission extension inside Pi
// reads it again on every tool call, at every turn boundary and while an
// approval card is open, so a mode change applies at once without restarting
// Pi (same PID, same Side Chat, same grants).
//
// Plan belongs to one session: a Plan entry names the Pi session it was chosen
// in, and any other session of that process reads it as Manual until the
// desktop writes again. Anything unreadable also reads as Manual (fail closed).

const crypto = require("node:crypto");
const { readRules } = require("./permission-rules.cjs");
const fs = require("node:fs");
const path = require("node:path");

const MODES = new Set(["manual", "accept-edits", "plan", "auto", "bypass"]);
const VERSION = 1;
const FILE_PATTERN = /^mode-[a-f0-9]{32}\.json$/;
// A note the person attached to a denial, for the approval card with that name (read once by the extension).
const COMMENT_PATTERN = /^mode-[a-f0-9]{32}\.json\.comment-[a-f0-9]{24}$/;
const APPROVAL_NAME = /^[a-f0-9]{24}$/;
const COMMENT_LIMIT = 2_000;

function validEntry(value) {
  return value && typeof value === "object" && value.v === VERSION && MODES.has(value.mode) &&
    Number.isSafeInteger(value.seq) && value.seq > 0 &&
    (value.sessionId === null || (typeof value.sessionId === "string" && value.sessionId.length > 0 && value.sessionId.length <= 200));
}

/** The note attached to the denial of approval card `approvalId`, removed as it is read; undefined without one. */
function takeComment(file, approvalId) {
  if (!file || !APPROVAL_NAME.test(approvalId)) return undefined;
  const target = `${file}.comment-${approvalId}`;
  try {
    const text = fs.readFileSync(target, "utf8").trim().slice(0, COMMENT_LIMIT);
    fs.unlinkSync(target);
    return text || undefined;
  } catch {
    return undefined;
  }
}

/** The entry in `file`, or undefined when it is missing, torn or not a channel entry. */
function readModeChannel(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return validEntry(parsed) ? { mode: parsed.mode, sessionId: parsed.sessionId, seq: parsed.seq, rules: readRules(parsed.rules) } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The mode that governs a tool call of `sessionId` right now. Without a channel
 * (Mission workers, tests) the launch mode applies; with one, the channel decides.
 */
function effectiveMode(file, sessionId, launchMode) {
  const none = readRules(undefined);
  if (!file) return { mode: MODES.has(launchMode) ? launchMode : "manual", seq: 0, rules: none };
  const entry = readModeChannel(file);
  if (!entry) return { mode: "manual", seq: -1, unreadable: true, rules: none };
  if (entry.mode === "plan" && entry.sessionId && entry.sessionId !== sessionId) {
    return { mode: "manual", seq: entry.seq, otherSession: true, rules: entry.rules };
  }
  return { mode: entry.mode, seq: entry.seq, rules: entry.rules };
}

function writeAtomically(file, data) {
  const staging = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  const handle = fs.openSync(staging, "w");
  try {
    fs.writeSync(handle, data);
    fs.fsyncSync(handle);
  } finally {
    fs.closeSync(handle);
  }
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(staging, file);
      return;
    } catch (error) {
      // A reader holding the file open without delete sharing: retry briefly.
      if (attempt >= 20 || !["EPERM", "EBUSY", "EACCES"].includes(error?.code)) {
        try { fs.unlinkSync(staging); } catch {}
        throw error;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    }
  }
}

/**
 * Channels for the Pi processes of this app instance, as files in `directory`.
 * Files left by an earlier run of this profile are removed on creation (one
 * instance runs per profile).
 */
function createModeChannels(directory) {
  if (typeof directory !== "string" || !path.isAbsolute(directory)) throw new Error("permission_channel_directory_invalid");
  fs.mkdirSync(directory, { recursive: true });
  for (const name of fs.readdirSync(directory)) {
    if (FILE_PATTERN.test(name) || COMMENT_PATTERN.test(name) || /^mode-[a-f0-9]{32}\.json\..+\.tmp$/.test(name)) {
      try { fs.unlinkSync(path.join(directory, name)); } catch {}
    }
  }

  // `rules`: the person's allow/ask/deny permission rules (permission-rules.cjs), applied in every mode.
  function open(initialMode, initialRules) {
    const file = path.join(directory, `mode-${crypto.randomBytes(16).toString("hex")}.json`);
    let seq = 0;
    let current;
    let closed = false;
    let rules = readRules(initialRules);
    function write({ mode, sessionId = null, rules: nextRules }) {
      if (closed) throw new Error("permission_channel_closed");
      if (!MODES.has(mode)) throw new Error("权限模式无效");
      if (sessionId !== null && (typeof sessionId !== "string" || !sessionId || sessionId.length > 200)) throw new Error("permission_channel_session_invalid");
      if (nextRules !== undefined) rules = readRules(nextRules);
      const entry = { v: VERSION, mode, sessionId: mode === "plan" ? sessionId : null, seq: ++seq, rules };
      writeAtomically(file, JSON.stringify(entry));
      current = { mode: entry.mode, sessionId: entry.sessionId, seq: entry.seq, rules };
      return current;
    }
    write({ mode: MODES.has(initialMode) ? initialMode : "manual" });
    return Object.freeze({
      file,
      write,
      current: () => current,
      /** Stores the note for one approval card; the extension reads it when that card is denied. */
      comment(approvalId, text) {
        if (closed) throw new Error("permission_channel_closed");
        if (!APPROVAL_NAME.test(approvalId) || typeof text !== "string") throw new Error("approval_comment_invalid");
        const note = text.trim().slice(0, COMMENT_LIMIT);
        if (!note) return false;
        writeAtomically(`${file}.comment-${approvalId}`, note);
        return true;
      },
      close() {
        if (closed) return;
        closed = true;
        try { fs.unlinkSync(file); } catch {}
        for (const name of fs.readdirSync(directory)) {
          if (name.startsWith(`${path.basename(file)}.comment-`)) { try { fs.unlinkSync(path.join(directory, name)); } catch {} }
        }
      },
    });
  }

  return Object.freeze({ directory, open });
}

module.exports = { createModeChannels, readModeChannel, effectiveMode, takeComment, PERMISSION_CHANNEL_ENV: "BEICHEN_WORKBENCH_PERMISSION_CHANNEL" };
