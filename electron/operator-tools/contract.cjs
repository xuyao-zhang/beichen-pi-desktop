"use strict";

const path = require("node:path");
const { createHash } = require("node:crypto");

const REQ_LIMIT = 192 * 1024;
const RES_LIMIT = 256 * 1024;
const TOKEN = /^[0-9a-f]{64}$/;
const IDENT = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,159}$/;
const STATUS = new Set(["pending", "in_progress", "completed"]);
const QUESTION_TYPES = new Set(["single", "multi", "text"]);
const CANCEL_CAUSES = new Set(["operator", "stop", "native-abort", "scope-changed", "disconnect", "closed", "restart", "timeout"]);
const MAX_PENDING = 100;
const TOOLS = Object.freeze(["AskUserQuestion", "TodoWrite"]);

function problem(code) { return Object.assign(new Error(code), { code }); }

function object(input, keys, code = "operator_invalid") {
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some((key) => !keys.includes(key))) throw problem(code);
  return input;
}

function identifier(input) {
  if (typeof input !== "string" || !IDENT.test(input)) throw problem("operator_identity_invalid");
  return input;
}

function chars(input, max, { empty = false, wrap = false } = {}) {
  if (typeof input !== "string" || input.length > max || !input.isWellFormed() || (!empty && !input.trim()) ||
    (wrap ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/ : /[\u0000-\u001f\u007f]/).test(input)) throw problem("operator_text_invalid");
  return input;
}

function normalizedScope(input) {
  object(input, ["sessionId", "cwd", "taskId"], "operator_scope_unavailable");
  const sessionId = identifier(input.sessionId);
  const taskId = input.taskId === undefined || input.taskId === null ? null : identifier(input.taskId);
  const cwd = input.cwd;
  if (typeof cwd !== "string" || cwd.length > 32_768 || !path.isAbsolute(cwd) || /[\u0000-\u001f]/.test(cwd)) throw problem("operator_scope_unavailable");
  return { sessionId, taskId, cwd: path.resolve(cwd) };
}

function cwdKey(value) { return process.platform === "win32" ? value.toLowerCase() : value; }

function scopeKey(scope) {
  return createHash("sha256").update(JSON.stringify([scope.sessionId, scope.taskId, cwdKey(scope.cwd)])).digest("hex");
}

function sameScope(a, b) {
  return Boolean(a && b && a.sessionId === b.sessionId && a.taskId === b.taskId && cwdKey(a.cwd) === cwdKey(b.cwd));
}

function within(value, from, to) { return Number.isSafeInteger(value) && value >= from && value <= to; }

function question(input) {
  const { requestId, questions, timeoutSeconds = 120 } = object(input, ["requestId", "questions", "timeoutSeconds"]);
  if (!Array.isArray(questions) || !within(questions.length, 1, 4) || !within(timeoutSeconds, 1, 600)) throw problem("operator_question_invalid");
  const used = new Set();
  const review = questions.map((input) => {
    const { id, header, question, kind, options, allowOther = false, minimum, maximum } = object(input,
      ["id", "header", "question", "kind", "options", "allowOther", "minimum", "maximum"]);
    const normalized = { id: identifier(id), header: chars(header, 80), question: chars(question, 900, { wrap: true }), kind };
    if (used.has(id) || !QUESTION_TYPES.has(kind) || typeof allowOther !== "boolean") throw problem("operator_question_invalid");
    used.add(id);
    if (kind === "text") {
      if (options !== undefined || minimum !== undefined || maximum !== undefined || allowOther) throw problem("operator_question_invalid");
      return normalized;
    }
    if (!Array.isArray(options) || !within(options.length, 2, 8)) throw problem("operator_question_invalid");
    const optionIds = new Set();
    const chosen = options.map((item) => {
      object(item, ["id", "label", "description"]);
      const identity = identifier(item.id);
      if (optionIds.has(identity)) throw problem("operator_question_invalid");
      optionIds.add(identity);
      return { id: identity, label: chars(item.label, 120),
        ...(item.description === undefined ? {} : { description: chars(item.description, 320, { wrap: true }) }) };
    });
    const count = options.length + (allowOther ? 1 : 0);
    const min = minimum ?? 1;
    const max = maximum ?? (kind === "single" ? 1 : count);
    if (!within(min, 1, count) || !within(max, min, count) || (kind === "single" && (min !== 1 || max !== 1))) throw problem("operator_question_invalid");
    return { ...normalized, options: chosen, allowOther, minimum: min, maximum: max };
  });
  return { requestId: identifier(requestId), questions: review, timeoutSeconds };
}

function answers(input, questions) {
  if (!Array.isArray(input) || input.length !== questions.length) throw problem("operator_answer_invalid");
  const byId = new Map();
  for (const value of input) {
    const { id, choices = [], text } = object(value, ["id", "choices", "text"], "operator_answer_invalid");
    if (!Array.isArray(choices) || choices.length > 8 || new Set(choices).size !== choices.length || byId.has(id)) throw problem("operator_answer_invalid");
    byId.set(identifier(id), { choices: choices.map(identifier), text });
  }
  return questions.map((spec) => {
    const value = byId.get(spec.id);
    if (!value) throw problem("operator_answer_invalid");
    const { choices, text } = value;
    if (spec.kind === "text") {
      if (choices.length) throw problem("operator_answer_invalid");
      return { id: spec.id, choices: [], text: chars(text, 2_000, { wrap: true }) };
    }
    if (text !== undefined && !spec.allowOther) throw problem("operator_answer_invalid");
    const size = choices.length + (text === undefined ? 0 : 1);
    if (!within(size, spec.minimum, spec.maximum) || choices.some((id) => !spec.options.some((option) => option.id === id))) throw problem("operator_answer_invalid");
    const ordered = spec.options.filter(({ id }) => choices.includes(id)).map(({ id }) => id);
    return { id: spec.id, choices: ordered, ...(text === undefined ? {} : { text: chars(text, 2_000, { wrap: true }) }) };
  });
}

function todos(input) {
  const { requestId, items, expectedRevision } = object(input, ["requestId", "items", "expectedRevision"]);
  if (!Array.isArray(items) || items.length > 48 || (expectedRevision !== undefined && !within(expectedRevision, 0, Number.MAX_SAFE_INTEGER))) {
    throw problem("operator_todos_invalid");
  }
  const used = new Set();
  return { requestId: identifier(requestId), expectedRevision, items: items.map((item) => {
    const { id, content, status, activeForm } = object(item, ["id", "content", "status", "activeForm"]);
    const normalized = chars(content, 240, { wrap: true });
    const stable = id === undefined ? `step-${createHash("sha256").update(normalized).digest("hex").slice(0, 20)}` : identifier(id);
    if (!STATUS.has(status) || used.has(stable)) throw problem("operator_todos_invalid");
    used.add(stable);
    return { id: stable, content: normalized, status, ...(activeForm === undefined ? {} : { activeForm: chars(activeForm, 160) }) };
  }) };
}

function grill(input) {
  const { enabled, topic } = object(input, ["enabled", "topic"]);
  if (typeof enabled !== "boolean" || (!enabled && topic !== undefined)) throw problem("operator_grill_invalid");
  return { enabled, ...(enabled ? { topic: chars(topic, 480, { wrap: true }) } : {}) };
}

module.exports = { REQ_LIMIT, RES_LIMIT, TOKEN, MAX_PENDING, CANCEL_CAUSES, TOOLS,
  problem, object, identifier, normalizedScope, scopeKey, sameScope, question, answers, todos, grill };
