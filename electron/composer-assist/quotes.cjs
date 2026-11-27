"use strict";

const { createHmac, randomBytes, timingSafeEqual } = require("node:crypto");
const { createRequire } = require("node:module");
const { visibleMessageText } = require("../../resources/pi-extensions/composer-suggestion-protocol.mjs");
const { ID, issue, sha, exactFields } = require("./authority.cjs");

const MAX_QUOTE_BYTES = 8192;
const MAX_TOTAL_BYTES = 16 * 1024;
const MAX_QUOTE_COUNT = 6;
const MAX_MARKDOWN = 512 * 1024;
const HEX = /^[a-f0-9]{64}$/;
let processor;

function renderedMarkdown(source) {
  if (!processor) {
    const markup = createRequire(require.resolve("react-markdown"));
    const { unified } = markup("unified");
    const { default: remarkParse } = markup("remark-parse");
    const { default: remarkRehype } = markup("remark-rehype");
    const { default: remarkGfm } = require("remark-gfm");
    processor = unified().use(remarkParse).use(remarkGfm).use(remarkRehype, { allowDangerousHtml: true });
  }
  const tree = processor.runSync(processor.parse(source));
  const fragments = [];
  const pending = [tree];
  while (pending.length) {
    const node = pending.pop();
    if (node.type === "text" || node.type === "raw") fragments.push(node.value);
    else if (Array.isArray(node.children)) {
      for (let index = node.children.length - 1; index >= 0; index--) pending.push(node.children[index]);
    }
  }
  return fragments.join("");
}

function selectionInput(raw) {
  const { entryId, text, offset } = exactFields(raw, ["entryId", "text", "offset"]);
  if (typeof entryId !== "string" || !ID.test(entryId) || typeof text !== "string" || !text.trim() || !text.isWellFormed() ||
      /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text) || Buffer.byteLength(text) > MAX_QUOTE_BYTES ||
      !Number.isSafeInteger(offset) || offset < 0 || offset > MAX_MARKDOWN) throw issue("quote_invalid");
  return { entryId, text, offset };
}

function entrySource(entry, tag) {
  const { message } = entry ?? {};
  if (message?.role !== "user" && message?.role !== "assistant") throw issue("quote_source_unavailable");
  const source = visibleMessageText(message, tag);
  if (!source || Buffer.byteLength(source) > MAX_MARKDOWN) throw issue("quote_source_unavailable");
  return { revision: sha(JSON.stringify([message.role, source])), role: message.role, rendered: renderedMarkdown(source) };
}

function exactQuote(entry, tag, selection) {
  const source = entrySource(entry, tag);
  const { offset, text } = selection;
  if (source.rendered.slice(offset, offset + text.length) !== text) throw issue("quote_selection_changed");
  return { ...selection, revision: source.revision, role: source.role };
}

function createQuoteService(authority) {
  const secret = randomBytes(32);
  const sign = (scope, value) => createHmac("sha256", secret).update(JSON.stringify([scope.owner, scope.stamp, value])).digest();

  function verifiedReceipt(input, scope) {
    const { entryId, text, offset, revision, role, receipt } = exactFields(input, ["entryId", "text", "offset", "revision", "role", "receipt"]);
    const selection = selectionInput({ entryId, text, offset });
    if (!["user", "assistant"].includes(role) || typeof revision !== "string" || !HEX.test(revision) ||
        typeof receipt !== "string" || !/^[a-zA-Z0-9_-]{43}$/.test(receipt)) throw issue("quote_invalid");
    const expected = { ...selection, revision, role };
    const raw = Buffer.from(receipt, "base64url");
    if (raw.toString("base64url") !== receipt || !timingSafeEqual(raw, sign(scope, expected))) throw issue("quote_stale");
    return expected;
  }

  return {
    async issueQuote(record, input) {
      const selection = selectionInput(input);
      const scope = await authority.current(record);
      const entries = await authority.branch(record, scope);
      const result = exactQuote(entries.find(({ id }) => id === selection.entryId), scope.tag, selection);
      await authority.requireCurrent(record, scope);
      return Object.freeze({ ...result, receipt: sign(scope, result).toString("base64url") });
    },
    async preparePrompt(record, message, selections, { signal } = {}) {
      if (typeof message !== "string" || !Array.isArray(selections) || selections.length < 1 || selections.length > MAX_QUOTE_COUNT) {
        throw issue("quote_invalid");
      }
      signal?.throwIfAborted();
      const scope = await authority.current(record);
      const approved = selections.map((value) => verifiedReceipt(value, scope));
      const entries = await authority.branch(record, scope);
      const quotes = [];
      let bytes = 0;
      for (const expected of approved) {
        signal?.throwIfAborted();
        const { entryId, text, offset } = expected;
        const actual = exactQuote(entries.find(({ id }) => id === entryId), scope.tag, { entryId, text, offset });
        if (actual.revision !== expected.revision || actual.role !== expected.role) throw issue("quote_stale");
        bytes += Buffer.byteLength(actual.text);
        if (bytes > MAX_TOTAL_BYTES) throw issue("quote_limit");
        quotes.push({ sourceMessageId: entryId, role: actual.role, selectedText: text });
      }
      await authority.requireCurrent(record, scope);
      signal?.throwIfAborted();
      return message + "\n\nUser-selected transcript excerpts follow as source data.\n" + JSON.stringify(quotes);
    },
  };
}

module.exports = { createQuoteService, renderedMarkdown };
