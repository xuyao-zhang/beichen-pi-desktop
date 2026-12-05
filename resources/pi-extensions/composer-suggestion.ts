import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { suggestionInstruction, withoutSuggestion } from "./composer-suggestion-protocol.mjs";
import { tagForSession } from "./composer-suggestion-key.mjs";
import { isLocalModelEndpoint } from "./context-budget.ts";
import { isZone2TailActive, setZone2Segment } from "./kv-prefix-probe.ts";

export default function composerSuggestion(pi: ExtensionAPI) {
  const secret = process.env.BEICHEN_COMPOSER_SUGGESTION_KEY;
  if (!tagForSession(secret, "native-verification")) return;
  pi.registerCommand("beichen-composer-suggestion-format", {
    description: "Verify the native composer suggestion format.",
    handler: async () => {},
  });
  if (process.env.BEICHEN_COMPOSER_SUGGESTIONS === "1") {
    pi.on("before_agent_start", (event, context) => {
      if (context.mode !== "rpc" || !context.model) return;
      const sessionId = context.sessionManager.getSessionId();
      // KV-7: Disable composer suggestion suffix protocol on local endpoints to prevent tag leaks and KV-prefix breaks.
      if (process.env.BEICHEN_COMPOSER_SUGGESTION_FORCE !== "1" && isLocalModelEndpoint(context.model?.baseUrl)) {
        if (isZone2TailActive()) setZone2Segment(sessionId, "composer-suggestion", null);
        return;
      }
      const instruction = suggestionInstruction(tagForSession(secret, sessionId));
      if (!instruction) return;
      if (isZone2TailActive()) {
        setZone2Segment(sessionId, "composer-suggestion", instruction);
        return;
      }
      return { systemPrompt: event.systemPrompt + "\n\n" + instruction };
    });
  }
  pi.on("context", (event, context) => {
    if (context.mode !== "rpc") return;
    // KV-7: Never retroactively truncate prior assistant messages on local endpoints (breaks Zone 1 KV cache prefix).
    if (process.env.BEICHEN_COMPOSER_SUGGESTION_FORCE !== "1" && isLocalModelEndpoint(context.model?.baseUrl)) return;
    const tag = tagForSession(secret, context.sessionManager.getSessionId());
    const messages = event.messages.map((message) => withoutSuggestion(message, tag));
    if (messages.some((message, index) => message !== event.messages[index])) return { messages };
  });
}
