export interface ThinkMessageLike {
  role?: string;
  content?: unknown;
}

export interface DegenerationTrigger {
  kind: "trigram-repeat" | "budget-exceeded";
  phase: "thinking" | "text";
  trigram?: string;
  count?: number;
  chars?: number;
}

export interface TrigramDetectorOptions {
  repeatThreshold?: number;
  windowSize?: number;
  minTokens?: number;
}

export interface TrigramDegenerationDetector {
  push(chunk: string): DegenerationTrigger | null;
  flush(): DegenerationTrigger | null;
  reset(): void;
  readonly triggered: DegenerationTrigger | null;
  readonly tokenCount: number;
}

export interface ThinkStreamOptions {
  detectDegeneration?: boolean;
  thinkingRepeatThreshold?: number;
  textRepeatThreshold?: number;
  maxThinkingChars?: number;
  trigramWindowSize?: number;
}

export interface ThinkStreamEvent {
  kind: "thinking" | "text" | "degeneration";
  delta?: string;
  trigger?: DegenerationTrigger;
}

export interface InlineThinkStreamParser {
  push(chunk: string): ThinkStreamEvent[];
  finalize(): ThinkStreamEvent[];
  readonly inThinking: boolean;
  readonly sawThinking: boolean;
  readonly degeneration: DegenerationTrigger | null;
}

export interface ExtractedInlineThink {
  changed: boolean;
  segments: Array<{ type: "thinking" | "text"; text: string }>;
  degeneration: DegenerationTrigger | null;
  closedGracefully: boolean;
}

type TagSpec = { open: string; closes: readonly string[] };
const TAGS: readonly TagSpec[] = [
  { open: "<think>", closes: ["</think>"] },
  { open: "<thought>", closes: ["</thought>"] },
  { open: "<|thought|>", closes: ["</|thought|>", "<|/thought|>"] },
];
const OPEN_TAGS = TAGS.map((t) => t.open);

const isCjk = (c: number) => (c >= 0x4e00 && c <= 0x9fff) || (c >= 0x3400 && c <= 0x4dbf) || (c >= 0x3040 && c <= 0x30ff) || (c >= 0xac00 && c <= 0xd7af);
const isWord = (c: number) => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;

export function createTrigramDegenerationDetector(
  phase: "thinking" | "text" = "thinking",
  options: TrigramDetectorOptions = {},
): TrigramDegenerationDetector {
  const limit = Math.max(2, options.repeatThreshold ?? (phase === "thinking" ? 4 : 5));
  const win = Math.max(12, options.windowSize ?? 96);
  const minTokens = Math.max(6, options.minTokens ?? 16);
  const ring: Array<string | undefined> = new Array(win);
  const counts = new Map<string, number>();
  let pos = 0, p2 = "", p1 = "", total = 0, word = "";
  let triggered: DegenerationTrigger | null = null;

  const step = (tok: string): DegenerationTrigger | null => {
    if (!tok || triggered) return triggered;
    total++;
    if (p2 && p1) {
      const key = `${p2}\0${p1}\0${tok}`;
      const old = ring[pos];
      if (old !== undefined) {
        const dec = (counts.get(old) ?? 1) - 1;
        if (dec <= 0) counts.delete(old); else counts.set(old, dec);
      }
      ring[pos] = key;
      pos = (pos + 1) % win;
      const next = (counts.get(key) ?? 0) + 1;
      counts.set(key, next);
      if (total >= minTokens && next >= limit) {
        return (triggered = { kind: "trigram-repeat", phase, trigram: `${p2} ${p1} ${tok}`, count: next });
      }
    }
    p2 = p1; p1 = tok;
    return null;
  };

  return {
    push(chunk: string) {
      if (triggered || !chunk) return triggered;
      for (let i = 0; i < chunk.length; i++) {
        const c = chunk.charCodeAt(i);
        if (isWord(c)) {
          word += chunk[i].toLowerCase();
          if (word.length >= 48) { const h = step(word); word = ""; if (h) return h; }
        } else {
          if (word) { const h = step(word); word = ""; if (h) return h; }
          if (isCjk(c)) { const h = step(chunk[i]); if (h) return h; }
        }
      }
      return null;
    },
    flush() {
      if (triggered || !word) return triggered;
      const w = word; word = "";
      return step(w);
    },
    reset() { ring.fill(undefined); counts.clear(); pos = total = 0; p2 = p1 = word = ""; triggered = null; },
    get triggered() { return triggered; },
    get tokenCount() { return total; },
  };
}

export function detectTrigramDegeneration(text: string, phase: "thinking" | "text" = "thinking", options?: TrigramDetectorOptions) {
  const d = createTrigramDegenerationDetector(phase, options);
  return d.push(text) ?? d.flush();
}

function matchTag(buf: string, idx: number, tags: readonly string[]) {
  let partial = false;
  const rem = buf.length - idx;
  for (const tag of tags) {
    if (rem >= tag.length) {
      if (buf.slice(idx, idx + tag.length).toLowerCase() === tag) return { tag, partial: false };
    } else if (tag.startsWith(buf.slice(idx).toLowerCase())) {
      partial = true;
    }
  }
  return { tag: null as string | null, partial };
}

export function createInlineThinkStreamParser(options: ThinkStreamOptions = {}): InlineThinkStreamParser {
  const detect = options.detectDegeneration !== false;
  const maxChars = options.maxThinkingChars ?? 0;
  const thinkDet = detect ? createTrigramDegenerationDetector("thinking", { repeatThreshold: options.thinkingRepeatThreshold ?? 4, windowSize: options.trigramWindowSize ?? 96 }) : null;
  const textDet = detect ? createTrigramDegenerationDetector("text", { repeatThreshold: options.textRepeatThreshold ?? 5, windowSize: options.trigramWindowSize ?? 96 }) : null;

  let active: TagSpec | null = null;
  let suppressThink = false, suppressText = false, sawThinking = false;
  let thinkChars = 0;
  let degeneration: DegenerationTrigger | null = null;
  let lineStart = true, spaces = 0, fenceChar = "", fenceLen = 0, ticks = 0, pending = "";

  const pushEv = (out: ThinkStreamEvent[], kind: "thinking" | "text", delta: string) => {
    if (!delta) return;
    const prev = out.at(-1);
    if (prev && prev.kind === kind && prev.delta !== undefined) prev.delta += delta;
    else out.push({ kind, delta });
  };

  const trip = (out: ThinkStreamEvent[], trigger: DegenerationTrigger) => {
    if (!degeneration) { degeneration = trigger; out.push({ kind: "degeneration", trigger }); }
  };

  const emit = (out: ThinkStreamEvent[], kind: "thinking" | "text", delta: string) => {
    if (!delta) return;
    if (kind === "thinking") {
      if (suppressThink) return;
      if (maxChars > 0 && thinkChars + delta.length > maxChars) {
        const allow = Math.max(0, maxChars - thinkChars);
        if (allow > 0) { thinkChars += allow; pushEv(out, "thinking", delta.slice(0, allow)); }
        suppressThink = true;
        return trip(out, { kind: "budget-exceeded", phase: "thinking", chars: thinkChars });
      }
      thinkChars += delta.length;
      const hit = thinkDet?.push(delta);
      if (hit) { suppressThink = true; return trip(out, hit); }
      return pushEv(out, "thinking", delta);
    }
    if (suppressText) return;
    const hit = textDet?.push(delta);
    if (hit) { suppressText = true; return trip(out, hit); }
    pushEv(out, "text", delta);
  };

  const resetCode = () => { lineStart = true; spaces = fenceLen = ticks = 0; fenceChar = ""; };

  const hasClosingFenceAhead = (text: string, from: number, fChar: string, fLen: number): boolean => {
    let idx = from;
    while (idx < text.length) {
      const nl = text.indexOf("\n", idx);
      if (nl < 0) break;
      let p = nl + 1;
      let sp = 0;
      while (p < text.length && text[p] === " " && sp < 3) { sp++; p++; }
      if (p < text.length && text[p] === fChar) {
        let q = p;
        while (q < text.length && text[q] === fChar) q++;
        if (q - p >= fLen) {
          let r = q;
          while (r < text.length && (text[r] === " " || text[r] === "\t")) r++;
          if (r === text.length || text[r] === "\n" || text[r] === "\r") return true;
        }
      }
      idx = nl + 1;
    }
    return false;
  };

  const run = (final: boolean): ThinkStreamEvent[] => {
    const out: ThinkStreamEvent[] = [];
    const buf = pending; pending = "";
    let i = 0, start = 0;
    const flush = (end: number) => { if (end > start) emit(out, active ? "thinking" : "text", buf.slice(start, end)); };
    const hold = (at: number) => { flush(at); pending = buf.slice(at); return out; };

    while (i < buf.length) {
      const ch = buf[i];
      if (fenceChar) {
        if (lineStart) {
          if (ch === " " && spaces < 3) { spaces++; i++; continue; }
          if (ch === fenceChar) {
            let j = i; while (j < buf.length && buf[j] === fenceChar) j++;
            if (!final && j === buf.length) return hold(i);
            if (j - i >= fenceLen) {
              let k = j; while (k < buf.length && (buf[k] === " " || buf[k] === "\t")) k++;
              if (!final && k === buf.length) return hold(i);
              if (k === buf.length || buf[k] === "\n" || buf[k] === "\r") { fenceChar = ""; fenceLen = spaces = 0; lineStart = false; i = k; continue; }
            }
            lineStart = false; spaces = 0; i = j; continue;
          }
          lineStart = false; spaces = 0;
        }
        if (active && ch === "<") {
          const res = matchTag(buf, i, active.closes);
          if (res.tag) {
            if (!hasClosingFenceAhead(buf, i + res.tag.length, fenceChar, fenceLen)) {
              if (!final && buf.length - i <= 4096) return hold(i);
              flush(i);
              active = null;
              suppressThink = false;
              resetCode();
              i += res.tag.length;
              start = i;
              continue;
            }
          } else if (!final && res.partial) {
            return hold(i);
          }
        }
        if (ch === "\n") { lineStart = true; spaces = 0; }
        i++; continue;
      }

      if (active && ch === "<") {
        const res = matchTag(buf, i, active.closes);
        if (res.tag) {
          flush(i);
          active = null;
          suppressThink = false;
          resetCode();
          i += res.tag.length;
          start = i;
          continue;
        }
        if (!final && res.partial) return hold(i);
      }

      if (ticks > 0) {
        if (ch === "`") {
          let j = i; while (j < buf.length && buf[j] === "`") j++;
          if (!final && j === buf.length) return hold(i);
          if (j - i === ticks) ticks = 0;
          lineStart = false; spaces = 0; i = j; continue;
        }
        if (ch === "\n") {
          if (lineStart) ticks = 0;
          lineStart = true; spaces = 0; i++; continue;
        }
        if (ch !== "\r") { lineStart = false; spaces = 0; }
        i++; continue;
      }

      if (lineStart) {
        if (ch === " " && spaces < 3) { spaces++; i++; continue; }
        if (ch === "`" || ch === "~") {
          let j = i; while (j < buf.length && buf[j] === ch) j++;
          if (!final && j === buf.length && j - i < 3) return hold(i);
          const count = j - i;
          if (count >= 3) {
            if (ch === "`") {
              const nl = buf.indexOf("\n", j);
              if (!final && nl < 0) return hold(i);
              if (!buf.slice(j, nl < 0 ? buf.length : nl).includes("`")) { fenceChar = "`"; fenceLen = count; lineStart = false; spaces = 0; i = j; continue; }
            } else { fenceChar = "~"; fenceLen = count; lineStart = false; spaces = 0; i = j; continue; }
          }
          if (ch === "`") ticks = count;
          lineStart = false; spaces = 0; i = j; continue;
        }
        if (ch !== "\r" && ch !== "\n") { lineStart = false; spaces = 0; }
      } else if (ch === "`") {
        let j = i; while (j < buf.length && buf[j] === "`") j++;
        if (!final && j === buf.length) return hold(i);
        ticks = j - i; i = j; continue;
      }

      if (ch === "<") {
        const res = matchTag(buf, i, active ? active.closes : OPEN_TAGS);
        if (res.tag) {
          flush(i);
          if (!active) {
            active = TAGS.find((t) => t.open === res.tag) ?? TAGS[0];
            sawThinking = true; suppressThink = false; thinkChars = 0; thinkDet?.reset();
          } else {
            active = null; suppressThink = false;
          }
          resetCode();
          i += res.tag.length; start = i; continue;
        }
        if (!final && res.partial) return hold(i);
      }

      if (ch === "\n") { lineStart = true; spaces = 0; }
      i++;
    }
    flush(buf.length);
    return out;
  };

  return {
    push(chunk: string) { if (!chunk) return []; pending += chunk; return run(false); },
    finalize() {
      const out = run(true);
      const hit = (active ? thinkDet : textDet)?.flush();
      if (hit) trip(out, hit);
      active = null; suppressThink = false;
      return out;
    },
    get inThinking() { return active !== null; },
    get sawThinking() { return sawThinking; },
    get degeneration() { return degeneration; },
  };
}

export function extractInlineThinkText(input: string, options: ThinkStreamOptions = {}): ExtractedInlineThink {
  if (!input || !input.includes("<")) {
    return { changed: false, segments: input ? [{ type: "text", text: input }] : [], degeneration: null, closedGracefully: false };
  }
  const parser = createInlineThinkStreamParser(options);
  const events = [...parser.push(input)];
  const unclosed = parser.inThinking;
  events.push(...parser.finalize());
  if (!parser.sawThinking && !parser.degeneration) {
    return { changed: false, segments: [{ type: "text", text: input }], degeneration: null, closedGracefully: false };
  }
  const merged: Array<{ type: "thinking" | "text"; text: string }> = [];
  for (const ev of events) {
    if ((ev.kind !== "thinking" && ev.kind !== "text") || !ev.delta) continue;
    const prev = merged.at(-1);
    if (prev && prev.type === ev.kind) prev.text += ev.delta;
    else merged.push({ type: ev.kind, text: ev.delta });
  }
  const segments: Array<{ type: "thinking" | "text"; text: string }> = [];
  for (const seg of merged) {
    if (seg.type === "thinking") {
      const t = seg.text.trim();
      if (t) segments.push({ type: "thinking", text: t });
    } else {
      const t = segments.length > 0 ? seg.text.replace(/^\s*\n/, "") : seg.text;
      if (t.trim()) segments.push({ type: "text", text: t.trimStart() });
    }
  }
  return { changed: true, segments, degeneration: parser.degeneration, closedGracefully: unclosed || parser.degeneration !== null };
}

type BlockLike = { type?: string; text?: unknown; thinking?: unknown; [key: string]: unknown };

export function normalizeInlineThinkBlocks<T extends ThinkMessageLike>(message: T, options: ThinkStreamOptions = {}): T {
  if (!message || message.role !== "assistant" || !Array.isArray(message.content)) return message;
  let changed = false;
  const next: BlockLike[] = [];
  for (const block of message.content as BlockLike[]) {
    if (block?.type !== "text" || typeof block.text !== "string" || !block.text.includes("<")) { next.push(block); continue; }
    const res = extractInlineThinkText(block.text, options);
    if (!res.changed) { next.push(block); continue; }
    changed = true;
    for (const seg of res.segments) {
      next.push(seg.type === "thinking" ? { type: "thinking", thinking: seg.text } : { ...block, type: "text", text: seg.text });
    }
  }
  return changed ? { ...message, content: next } : message;
}
