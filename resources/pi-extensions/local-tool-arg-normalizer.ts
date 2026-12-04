/**
 * 4-Stage Zero-LLM Tool-Call Argument Normalizer (Pi Extension runtime module).
 * Mirrors `electron/workbench/tool-arg-repair.cjs` so Pi child processes work
 * inside unpacked `resources/pi-extensions/**` with zero external dependencies.
 */

export interface JsonSchemaLike {
  type?: string | string[];
  properties?: Record<string, JsonSchemaLike>;
  items?: JsonSchemaLike;
  required?: string[];
  additionalProperties?: boolean;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  pattern?: string;
  enum?: unknown[];
}

export interface ToolArgRepairOptions {
  toolName?: string;
  schema?: JsonSchemaLike | null;
  strictPaths?: boolean;
  allowlistAliases?: Record<string, readonly string[]>;
}

export interface ToolArgRepairResult {
  ok: boolean;
  args: Record<string, unknown> | null;
  repaired: boolean;
  stages: string[];
  aliasesApplied: Array<{ from: string; to: string }>;
  coercionsApplied: Array<{ key: string; fromType: string; toType: string }>;
  errors: string[];
}

const PROTECTED_SEGMENTS = /^\.(?:git|ssh|codex|claude|gemini|pi|beichen)$/i;

export const DEFAULT_PARAM_ALIASES: Record<string, readonly string[]> = Object.freeze({
  path: ["file_path", "filepath", "file", "target_path", "filename"],
  oldText: ["old_text", "old_string", "search", "find", "original"],
  newText: ["new_text", "new_string", "replace", "replacement"],
  content: ["text", "body", "file_content"],
  command: ["cmd", "shell_command"],
  offset: ["start_line", "startLine", "from"],
  limit: ["max_lines", "maxLines", "count"],
  patch: ["diff", "patch_text"],
  query: ["pattern", "search_query"],
});

const TOOL_KNOWN_KEYS: Record<string, readonly string[]> = Object.freeze({
  read: ["path", "offset", "limit"],
  write: ["path", "content"],
  edit: ["path", "oldText", "newText", "edits"],
  multi_edit: ["files"],
  apply_patch: ["patch"],
  bash: ["command", "timeout"],
  powershell: ["command", "timeout"],
  grep: ["query", "path", "limit"],
  find: ["query", "path", "limit"],
});

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function stripThinkPrefix(raw: string): { text: string; changed: boolean } {
  let text = String(raw || "").trim();
  let changed = false;

  const closedPattern = /^(?:<(?:think|thought|\|thought\|)>[\s\S]*?<\/(?:think|thought|\|thought\|)>|<\|thought\|>[\s\S]*?<\|\/thought\|>)\s*/i;
  while (closedPattern.test(text)) {
    text = text.replace(closedPattern, "").trimStart();
    changed = true;
  }

  const openMatch = /^<(?:think|thought|\|thought\|)>/i.exec(text);
  if (openMatch) {
    const rest = text.slice(openMatch[0].length);
    const fenceIdx = rest.search(/```/);
    const xmlIdx = rest.search(/<(?:tool_call|function_call|arguments)\b/i);
    const jsonIdx = rest.indexOf("{");
    const candidates = [fenceIdx, xmlIdx, jsonIdx].filter((idx) => idx >= 0);
    if (candidates.length > 0) {
      text = rest.slice(Math.min(...candidates)).trim();
      changed = true;
    }
  }
  return { text, changed };
}

export function extractFromWrappers(raw: string): { text: string; changed: boolean } {
  let text = String(raw || "").trim();
  let changed = false;

  const xmlPatterns = [
    /<tool_call\b[^>]*>([\s\S]*?)<\/tool_call>/i,
    /<function_call\b[^>]*>([\s\S]*?)<\/function_call>/i,
    /<arguments\b[^>]*>([\s\S]*?)<\/arguments>/i,
  ];
  for (const pattern of xmlPatterns) {
    const match = pattern.exec(text);
    if (match) {
      text = match[1].trim();
      changed = true;
      break;
    }
  }

  const fenceMatch = /```(?:json|jsonc|javascript|js)?[ \t]*\r?\n([\s\S]*?)```/i.exec(text);
  if (fenceMatch) {
    text = fenceMatch[1].trim();
    changed = true;
  } else {
    const firstBrace = text.indexOf("{");
    const lastBrace = text.lastIndexOf("}");
    if (firstBrace > 0 && lastBrace > firstBrace) {
      text = text.slice(firstBrace, lastBrace + 1).trim();
      changed = true;
    }
  }

  return { text, changed };
}

function quoteUnquotedKeys(text: string): string {
  let out = "";
  let i = 0;
  let inString = false;
  let escaped = false;
  let expectKey = false;
  const stack: string[] = [];

  while (i < text.length) {
    const ch = text[i];
    if (inString) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      i++;
      continue;
    }
    if (ch === '"') { inString = true; expectKey = false; out += ch; i++; continue; }
    if (ch === "{") { stack.push("{"); expectKey = true; out += ch; i++; continue; }
    if (ch === "[") { stack.push("["); expectKey = false; out += ch; i++; continue; }
    if (ch === "}" || ch === "]") { stack.pop(); expectKey = false; out += ch; i++; continue; }
    if (ch === ",") { expectKey = stack.at(-1) === "{"; out += ch; i++; continue; }
    if (expectKey && /[A-Za-z_$]/.test(ch)) {
      let j = i;
      while (j < text.length && /[A-Za-z0-9_$-]/.test(text[j])) j++;
      let k = j;
      while (k < text.length && /\s/.test(text[k])) k++;
      if (text[k] === ":") {
        out += `"${text.slice(i, j)}"`;
        expectKey = false;
        i = j;
        continue;
      }
    }
    if (!/\s/.test(ch)) expectKey = false;
    out += ch;
    i++;
  }
  return out;
}

function stripTrailingCommas(text: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; out += ch; continue; }
    if (ch === ",") {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j])) j++;
      if (text[j] === "}" || text[j] === "]") continue;
    }
    out += ch;
  }
  return out;
}

function balanceTrailingDelimiters(text: string, maxMissing: number): string {
  const stack: string[] = [];
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; continue; }
    if (ch === "{") stack.push("}");
    else if (ch === "[") stack.push("]");
    else if ((ch === "}" || ch === "]") && stack.at(-1) === ch) stack.pop();
  }
  if (!inString && stack.length > 0 && stack.length <= maxMissing) {
    return text + stack.reverse().join("");
  }
  return text;
}

export function repairJsonSyntax(raw: string): { ok: boolean; value: unknown; repaired: boolean } {
  const input = String(raw || "").trim();
  if (!input) return { ok: false, value: null, repaired: false };

  try {
    return { ok: true, value: JSON.parse(input), repaired: false };
  } catch {
    // Deterministic repair below.
  }

  let out = "";
  let i = 0;
  let inDouble = false;
  let inSingle = false;
  let escaped = false;

  while (i < input.length) {
    const ch = input[i];
    const next = input[i + 1];

    if (inDouble) {
      if (escaped) { out += ch; escaped = false; }
      else if (ch === "\\") { out += ch; escaped = true; }
      else if (ch === '"') { out += ch; inDouble = false; }
      else if (ch === "\n") out += "\\n";
      else if (ch === "\r") out += "\\r";
      else if (ch === "\t") out += "\\t";
      else out += ch;
      i++;
      continue;
    }

    if (inSingle) {
      if (escaped) {
        if (ch === "'") out += "'";
        else if (ch === '"') out += '\\"';
        else out += `\\${ch}`;
        escaped = false;
      } else if (ch === "\\") escaped = true;
      else if (ch === "'") { out += '"'; inSingle = false; }
      else if (ch === '"') out += '\\"';
      else if (ch === "\n") out += "\\n";
      else if (ch === "\r") out += "\\r";
      else if (ch === "\t") out += "\\t";
      else out += ch;
      i++;
      continue;
    }

    if (ch === "/" && next === "/") {
      i += 2;
      while (i < input.length && input[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < input.length && !(input[i] === "*" && input[i + 1] === "/")) i++;
      i += 2;
      continue;
    }
    if (ch === '"') { inDouble = true; out += ch; i++; continue; }
    if (ch === "'") { inSingle = true; out += '"'; i++; continue; }
    out += ch;
    i++;
  }

  out = balanceTrailingDelimiters(stripTrailingCommas(quoteUnquotedKeys(out)), 2);
  try {
    return { ok: true, value: JSON.parse(out), repaired: true };
  } catch {
    return { ok: false, value: null, repaired: true };
  }
}

export function validateToolPathSafety(value: unknown): { ok: boolean; error?: string } {
  if (typeof value !== "string" || !value.trim()) return { ok: false, error: "empty_path" };
  if (value.includes("\0")) return { ok: false, error: "nul_byte_in_path" };
  const segments = value.replaceAll("\\", "/").split("/").filter(Boolean);
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (seg === "..") return { ok: false, error: "path_traversal" };
    if (PROTECTED_SEGMENTS.test(seg)) return { ok: false, error: `protected_path:${seg}` };
    if (seg.includes(":") && !(i === 0 && /^[A-Za-z]:$/.test(seg))) {
      return { ok: false, error: "unsafe_stream_path" };
    }
  }
  return { ok: true };
}

function coerceScalar(
  value: unknown,
  propSchema: JsonSchemaLike | undefined,
  key: string,
  coercionsApplied: Array<{ key: string; fromType: string; toType: string }>,
): unknown {
  if (!propSchema) return value;
  const targetType = Array.isArray(propSchema.type) ? propSchema.type[0] : propSchema.type;
  if (targetType === "integer" && typeof value === "string") {
    const trimmed = value.trim();
    if (/^-?\d+$/.test(trimmed)) {
      const parsed = Number(trimmed);
      if (Number.isSafeInteger(parsed)) {
        coercionsApplied.push({ key, fromType: "string", toType: "integer" });
        return parsed;
      }
    }
  } else if (targetType === "number" && typeof value === "string") {
    const trimmed = value.trim();
    if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
      const parsed = Number(trimmed);
      if (Number.isFinite(parsed)) {
        coercionsApplied.push({ key, fromType: "string", toType: "number" });
        return parsed;
      }
    }
  } else if (targetType === "boolean" && typeof value === "string") {
    const lower = value.trim().toLowerCase();
    if (lower === "true" || lower === "false") {
      coercionsApplied.push({ key, fromType: "string", toType: "boolean" });
      return lower === "true";
    }
  } else if ((targetType === "array" || targetType === "object") && typeof value === "string") {
    const trimmed = value.trim();
    if ((targetType === "array" && trimmed.startsWith("[")) || (targetType === "object" && trimmed.startsWith("{"))) {
      const parsed = repairJsonSyntax(trimmed);
      if (parsed.ok && ((targetType === "array" && Array.isArray(parsed.value)) || (targetType === "object" && isPlainObject(parsed.value)))) {
        coercionsApplied.push({ key, fromType: "string", toType: targetType });
        return parsed.value;
      }
    }
  }
  return value;
}

function normalizeObject(
  obj: Record<string, unknown>,
  schema: JsonSchemaLike | null | undefined,
  toolName: string,
  aliasTable: Record<string, readonly string[]>,
  aliasesApplied: Array<{ from: string; to: string }>,
  coercionsApplied: Array<{ key: string; fromType: string; toType: string }>,
  pathPrefix = "",
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...obj };
  const allowedTargets = new Set(
    schema?.properties ? Object.keys(schema.properties) : (TOOL_KNOWN_KEYS[toolName] ?? Object.keys(aliasTable)),
  );
  const reverseAlias = new Map<string, string>();
  for (const [canonical, aliases] of Object.entries(aliasTable)) {
    if (!allowedTargets.has(canonical)) continue;
    for (const alias of aliases) reverseAlias.set(alias, canonical);
  }

  for (const key of Object.keys(result)) {
    const canonical = reverseAlias.get(key);
    if (canonical && !(canonical in result)) {
      result[canonical] = result[key];
      delete result[key];
      aliasesApplied.push({ from: pathPrefix ? `${pathPrefix}.${key}` : key, to: pathPrefix ? `${pathPrefix}.${canonical}` : canonical });
    }
  }

  const props = schema?.properties;
  for (const key of Object.keys(result)) {
    const fullKey = pathPrefix ? `${pathPrefix}.${key}` : key;
    const propSchema = props?.[key];
    let val = coerceScalar(result[key], propSchema, fullKey, coercionsApplied);
    if (propSchema?.type === "object" && isPlainObject(val)) {
      val = normalizeObject(val, propSchema, "", aliasTable, aliasesApplied, coercionsApplied, fullKey);
    } else if (propSchema?.type === "array" && Array.isArray(val) && propSchema.items?.type === "object") {
      val = val.map((item, idx) =>
        isPlainObject(item)
          ? normalizeObject(item, propSchema.items, "", aliasTable, aliasesApplied, coercionsApplied, `${fullKey}[${idx}]`)
          : item,
      );
    }
    result[key] = val;
  }
  return result;
}

function validateSchema(value: unknown, schema: JsonSchemaLike, label: string, errors: string[]) {
  const expected = schema.type;
  if (expected === "object") {
    if (!isPlainObject(value)) { errors.push(`${label}: expected object`); return; }
    for (const req of schema.required ?? []) {
      if (!(req in value) || value[req] === undefined) errors.push(`${label}.${req}: required`);
    }
    const props = schema.properties ?? {};
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!(key in props)) errors.push(`${label}.${key}: unexpected property`);
      }
    }
    for (const [key, propSchema] of Object.entries(props)) {
      if (key in value && value[key] !== undefined) validateSchema(value[key], propSchema, `${label}.${key}`, errors);
    }
    return;
  }
  if (expected === "array") {
    if (!Array.isArray(value)) { errors.push(`${label}: expected array`); return; }
    if (typeof schema.minItems === "number" && value.length < schema.minItems) errors.push(`${label}: minItems ${schema.minItems}`);
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) errors.push(`${label}: maxItems ${schema.maxItems}`);
    if (schema.items) {
      for (let i = 0; i < value.length; i++) validateSchema(value[i], schema.items, `${label}[${i}]`, errors);
    }
    return;
  }
  if (expected === "string") {
    if (typeof value !== "string") { errors.push(`${label}: expected string`); return; }
    if (typeof schema.minLength === "number" && value.length < schema.minLength) errors.push(`${label}: minLength ${schema.minLength}`);
    if (typeof schema.maxLength === "number" && value.length > schema.maxLength) errors.push(`${label}: maxLength ${schema.maxLength}`);
    if (typeof schema.pattern === "string" && !(new RegExp(schema.pattern).test(value))) errors.push(`${label}: pattern mismatch`);
    if (Array.isArray(schema.enum) && !schema.enum.includes(value)) errors.push(`${label}: enum mismatch`);
    return;
  }
  if (expected === "integer") {
    if (typeof value !== "number" || !Number.isSafeInteger(value)) { errors.push(`${label}: expected integer`); return; }
    if (typeof schema.minimum === "number" && value < schema.minimum) errors.push(`${label}: minimum ${schema.minimum}`);
    if (typeof schema.maximum === "number" && value > schema.maximum) errors.push(`${label}: maximum ${schema.maximum}`);
    return;
  }
  if (expected === "number") {
    if (typeof value !== "number" || !Number.isFinite(value)) { errors.push(`${label}: expected number`); return; }
    if (typeof schema.minimum === "number" && value < schema.minimum) errors.push(`${label}: minimum ${schema.minimum}`);
    if (typeof schema.maximum === "number" && value > schema.maximum) errors.push(`${label}: maximum ${schema.maximum}`);
    return;
  }
  if (expected === "boolean" && typeof value !== "boolean") {
    errors.push(`${label}: expected boolean`);
  }
}

export function repairToolArguments(rawInput: unknown, options: ToolArgRepairOptions = {}): ToolArgRepairResult {
  const { toolName = "", schema = null, strictPaths = true, allowlistAliases = DEFAULT_PARAM_ALIASES } = options;
  const stages: string[] = [];
  const aliasesApplied: Array<{ from: string; to: string }> = [];
  const coercionsApplied: Array<{ key: string; fromType: string; toType: string }> = [];
  const errors: string[] = [];

  let parsedObj: Record<string, unknown> | null = null;
  if (typeof rawInput === "string") {
    const s1 = stripThinkPrefix(rawInput);
    if (s1.changed) stages.push("strip-think-prefix");
    const s2 = extractFromWrappers(s1.text);
    if (s2.changed) stages.push("extract-wrapper");
    const s3 = repairJsonSyntax(s2.text);
    if (!s3.ok || !isPlainObject(s3.value)) {
      return { ok: false, args: null, repaired: stages.length > 0, stages, aliasesApplied, coercionsApplied, errors: ["invalid_json"] };
    }
    if (s3.repaired) stages.push("repair-json");
    parsedObj = s3.value;

    if (typeof parsedObj.name === "string" && "arguments" in parsedObj && (!toolName || parsedObj.name === toolName)) {
      let inner = parsedObj.arguments;
      if (typeof inner === "string") {
        const innerParsed = repairJsonSyntax(inner);
        if (innerParsed.ok && isPlainObject(innerParsed.value)) {
          inner = innerParsed.value;
          if (!stages.includes("repair-json") && innerParsed.repaired) stages.push("repair-json");
        }
      }
      if (isPlainObject(inner)) {
        parsedObj = inner;
        if (!stages.includes("extract-wrapper")) stages.push("extract-wrapper");
      }
    }
  } else if (isPlainObject(rawInput)) {
    parsedObj = rawInput;
  } else {
    return { ok: false, args: null, repaired: false, stages, aliasesApplied, coercionsApplied, errors: ["expected_object_or_json_string"] };
  }

  const normalized = normalizeObject(parsedObj, schema, toolName, allowlistAliases, aliasesApplied, coercionsApplied);
  if (aliasesApplied.length > 0 || coercionsApplied.length > 0) stages.push("schema-coerce-alias");

  if (schema) validateSchema(normalized, schema, "args", errors);
  if (strictPaths && (!toolName || ["read", "write", "edit", "multi_edit", "grep", "find"].includes(toolName))) {
    if (typeof normalized.path === "string") {
      const check = validateToolPathSafety(normalized.path);
      if (!check.ok) errors.push(`path:${check.error}`);
    }
    if (Array.isArray(normalized.files)) {
      for (let i = 0; i < normalized.files.length; i++) {
        const entry = normalized.files[i];
        if (isPlainObject(entry) && typeof entry.path === "string") {
          const check = validateToolPathSafety(entry.path);
          if (!check.ok) errors.push(`files[${i}].path:${check.error}`);
        }
      }
    }
  }

  return {
    ok: errors.length === 0,
    args: errors.length === 0 ? normalized : null,
    repaired: stages.length > 0,
    stages,
    aliasesApplied,
    coercionsApplied,
    errors,
  };
}
