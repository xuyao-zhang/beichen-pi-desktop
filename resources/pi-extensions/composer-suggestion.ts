import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { suggestionInstruction, withoutSuggestion } from "./composer-suggestion-protocol.mjs";
import { tagForSession } from "./composer-suggestion-key.mjs";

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
      const instruction = suggestionInstruction(tagForSession(secret, context.sessionManager.getSessionId()));
      if (instruction) return { systemPrompt: event.systemPrompt + "\n\n" + instruction };
    });
  }
  pi.on("context", (event, context) => {
    if (context.mode !== "rpc") return;
    const tag = tagForSession(secret, context.sessionManager.getSessionId());
    const messages = event.messages.map((message) => withoutSuggestion(message, tag));
    if (messages.some((message, index) => message !== event.messages[index])) return { messages };
  });
}
