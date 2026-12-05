"use strict";

const { loadComposerProtocolKey, createAuthority } = require("./authority.cjs");
const { createSuggestionTracker } = require("./suggestions.cjs");
const { createQuoteService } = require("./quotes.cjs");

function createComposerAssist({ stateDir, resolveScope, readTimeline, notify = () => {} }) {
  const secret = loadComposerProtocolKey(stateDir);
  const authority = createAuthority({ secret, resolveScope, readTimeline });
  const suggestion = createSuggestionTracker(authority, notify);
  const quote = createQuoteService(authority);
  return Object.freeze({
    // The configured foreground Pi subprocess alone receives this value.
    suggestionEnvironment(enabled) {
      return {
        BEICHEN_COMPOSER_SUGGESTIONS: enabled === true ? "1" : "0",
        BEICHEN_COMPOSER_SUGGESTION_KEY: secret,
        ...(process.env.BEICHEN_COMPOSER_SUGGESTION_FORCE === "1" ? { BEICHEN_COMPOSER_SUGGESTION_FORCE: "1" } : {}),
      };
    },
    observe: suggestion.observe,
    invalidate: suggestion.invalidate,
    view: suggestion.view,
    issueQuote: quote.issueQuote,
    preparePrompt: quote.preparePrompt,
  });
}

module.exports = { createComposerAssist };
