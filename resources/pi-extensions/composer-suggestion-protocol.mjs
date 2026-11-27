const TAG = /^[a-f0-9]{32}$/;
const encoder = new TextEncoder();

function label(tag) { return TAG.test(tag ?? "") ? `<<beichen-next-prompt:${tag}>> ` : undefined; }

export function suggestionInstruction(tag) {
  const marker = label(tag);
  return marker ? `If one useful follow-up is clear, end the final answer with two line breaks, then ${marker}followed by one JSON string containing a short user-style follow-up. Omit this line otherwise.` : "";
}

export function nativeText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.filter((item) => item?.type === "text" && typeof item.text === "string").map(({ text }) => text).join("");
}

function eligible(message) {
  return message?.role === "assistant" && message.stopReason === "stop" &&
    !message.errorMessage && (!Array.isArray(message.content) || !message.content.some((item) => item?.type === "toolCall"));
}

function openFence(text) {
  let active;
  for (const line of text.split(/\r?\n/)) {
    const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (!fence) continue;
    const [mark, tail] = fence.slice(1);
    if (!active) active = mark;
    else if (mark[0] === active[0] && mark.length >= active.length && !tail.trim()) active = undefined;
  }
  return Boolean(active);
}

export function parseSuggestion(message, tag) {
  const labelText = label(tag);
  if (!labelText || !eligible(message)) return undefined;
  const boundary = "\n\n" + labelText;
  const text = nativeText(message.content);
  const end = text.trimEnd();
  const marker = end.lastIndexOf(boundary);
  if (marker < 1 || end.indexOf(boundary) !== marker) return undefined;
  const encoded = end.slice(marker + boundary.length);
  if (!encoded.startsWith('"') || !encoded.endsWith('"') || encoded.includes("\n") || encoded.length > 1024) return undefined;
  const visible = text.slice(0, marker);
  if (!visible.trim() || openFence(visible)) return undefined;
  let textProposal;
  try { textProposal = JSON.parse(encoded); } catch { return undefined; }
  if (typeof textProposal !== "string" || textProposal !== textProposal.trim() || !textProposal || !textProposal.isWellFormed() ||
      [...textProposal].length > 160 || encoder.encode(textProposal).length > 320 ||
      /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/u.test(textProposal) ||
      /^[/$]/.test(textProposal)) return undefined;
  return { text: textProposal, visible };
}

function pendingJson(value) {
  if (!value) return true;
  if (value[0] !== '"' || value.length > 1024 || /[\u0000-\u001f]/u.test(value)) return false;
  for (let index = 1; index < value.length; index++) {
    if (value[index] === "\\") index++;
    else if (value[index] === '"') return false;
  }
  return true;
}

function streamingVisible(message, tag, text) {
  const labelText = label(tag);
  if (!labelText || message?.role !== "assistant" || message.errorMessage) return text;
  const boundary = "\n\n" + labelText;
  const boundaryAt = text.lastIndexOf("\n\n");
  if (boundaryAt < 1) return text;
  const tail = text.slice(boundaryAt);
  if (tail.length < 3) return text;
  const provisional = (tail.length <= boundary.length && boundary.startsWith(tail)) ||
    (tail.startsWith(boundary) && pendingJson(tail.slice(boundary.length)));
  const visible = text.slice(0, boundaryAt);
  if (provisional && visible.trim() && !openFence(visible)) return visible;
  return parseSuggestion({ ...message, stopReason: "stop" }, tag)?.visible ?? text;
}

export function visibleMessageText(message, tag, live = false) {
  const source = nativeText(message?.content);
  return live ? streamingVisible(message, tag, source) : parseSuggestion(message, tag)?.visible ?? source;
}

export function withoutSuggestion(message, tag) {
  const parsed = parseSuggestion(message, tag);
  if (!parsed) return message;
  if (typeof message.content === "string") return { ...message, content: parsed.visible };
  let remaining = parsed.visible.length;
  const content = [];
  for (const entry of message.content) {
    if (entry?.type !== "text") content.push(entry);
    else if (remaining > 0 && typeof entry.text === "string") {
      const text = entry.text.slice(0, remaining);
      content.push(text === entry.text ? entry : { ...entry, text });
      remaining -= text.length;
    }
  }
  return { ...message, content };
}
