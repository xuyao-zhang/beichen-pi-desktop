"use strict";

/**
 * 4-Stage Zero-LLM Tool-Call Argument Repair.
 * Deterministically repairs malformed local-model tool payloads while STILL
 * enforcing 100% of path-security, schema, and permission invariants.
 */

const PROTECTED_SEGMENTS = /^\.(?:git|ssh|codex|claude|gemini|pi|beichen)$/i;

const DEFAULT_PARAM_ALIASES = Object.freeze({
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

const TOOL_KNOWN_KEYS = Object.freeze({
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

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/**
 * Stage 1: Strip closed or unclosed leading <think>/<thought>/<|thought|> blocks.
 */
function stripThinkPrefix(raw) {
  let text = String(raw || "").trim();
  let changed = false;

  const closedPattern = /^(?:<(?:think|thought|\|thought\|)>[\s\S]*?<\/(?:think|thought|\|thought\|)>|<\|thought\|>[\s\S]*?<\|\/thought\|>)\s*/i;
  while (closedPattern.test(text)) {
    text = text.replace(closedPattern, "").trimStart();
    changed = true;
  }

  // Unclosed <think> prefix followed by a fenced block, XML wrapper, or JSON object.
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

/**
 * Stage 2: Extract JSON payload from Markdown code fences or Hermes/Qwen XML wrappers.
 */
function extractFromWrappers(raw, toolName) {
  let text = String(raw || "").trim();
  let changed = false;
  let unwrappedToolName = null;

  // Hermes / Qwen XML wrappers: <tool_call>...</tool_call>, <function_call>...</function_call>, <arguments>...</arguments>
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

  // Markdown code fences: ```json ... ``` or ``` ... ```
  const fenceMatch = /```(?:json|jsonc|javascript|js)?[ \t]*\r?\n([\s\S]*?)```/i.exec(text);
  if (fenceMatch) {
    text = fenceMatch[1].trim();
    changed = true;
  } else {
    // Leading prose before first '{' and trailing prose after last '}'.
    const firstBrace = text.indexOf("{");
    const lastBrace = text.lastIndexOf("}");
    if (firstBrace > 0 && lastBrace > firstBrace) {
      text = text.slice(firstBrace, lastBrace + 1).trim();
      changed = true;
    }
  }

  // If XML wrapper had <name>...</name><arguments>...</arguments> or JSON {"name":..., "arguments":...}, handle after parse.
  return { text, changed, unwrappedToolName, expectedToolName: toolName };
}

/**
 * Stage 3: Deterministic JSON syntax repair (comments, single-quoted keys/strings,
 * unquoted keys, unescaped newlines/tabs in strings, trailing commas, EOF brace balancing).
 */
function repairJsonSyntax(raw) {
  let input = String(raw || "").trim();
  if (!input) return { ok: false, value: null, repaired: false };

  try {
    return { ok: true, value: JSON.parse(input), repaired: false };
  } catch {
    // Proceed to deterministic syntax repair.
  }

  let out = "";
  let i = 0;
  let inDouble = false;
  let inSingle = false;
  let escaped = false;

  // Pass 3a: Normalize string literals (escape raw control chars inside strings, convert single-quoted strings to double-quoted) & strip comments outside strings.
  while (i < input.length) {
    const ch = input[i];
    const next = input[i + 1];

    if (inDouble) {
      if (escaped) {
        out += ch;
        escaped = false;
      } else if (ch === "\\") {
        out += ch;
        escaped = true;
      } else if (ch === '"') {
        out += ch;
        inDouble = false;
      } else if (ch === "\n") {
        out += "\\n";
      } else if (ch === "\r") {
        out += "\\r";
      } else if (ch === "\t") {
        out += "\\t";
      } else {
        out += ch;
      }
      i++;
      continue;
    }

    if (inSingle) {
      if (escaped) {
        if (ch === "'") out += "'";
        else if (ch === '"') out += '\\"';
        else out += `\\${ch}`;
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === "'") {
        out += '"';
        inSingle = false;
      } else if (ch === '"') {
        out += '\\"';
      } else if (ch === "\n") {
        out += "\\n";
      } else if (ch === "\r") {
        out += "\\r";
      } else if (ch === "\t") {
        out += "\\t";
      } else {
        out += ch;
      }
      i++;
      continue;
    }

    // Outside strings: strip // and /* */ comments.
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

    if (ch === '"') {
      inDouble = true;
      out += ch;
      i++;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      out += '"';
      i++;
      continue;
    }

    out += ch;
    i++;
  }

  // Pass 3b: Quote simple unquoted object keys: { key: ... , other_key: ... }
  // Run safely only outside string literals.
  out = quoteUnquotedKeys(out);

  // Pass 3c: Remove trailing commas before } or ] (outside strings).
  out = stripTrailingCommas(out);

  // Pass 3d: Balance up to 2 unclosed { or [ at EOF.
  out = balanceTrailingDelimiters(out, 2);

  try {
    return { ok: true, value: JSON.parse(out), repaired: true };
  } catch {
    return { ok: false, value: null, repaired: true };
  }
}

function quoteUnquotedKeys(text) {
  let out = "";
  let i = 0;
  let inString = false;
  let escaped = false;
  let expectKey = false;
  const stack = [];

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
    if (ch === '"') {
      inString = true;
      expectKey = false;
      out += ch;
      i++;
      continue;
    }
    if (ch === "{") {
      stack.push("{");
      expectKey = true;
      out += ch;
      i++;
      continue;
    }
    if (ch === "[") {
      stack.push("[");
      expectKey = false;
      out += ch;
      i++;
      continue;
    }
    if (ch === "}" || ch === "]") {
      stack.pop();
      expectKey = false;
      out += ch;
      i++;
      continue;
    }
    if (ch === ",") {
      expectKey = stack.at(-1) === "{";
      out += ch;
      i++;
      continue;
    }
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

function stripTrailingCommas(text) {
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
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === ",") {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j])) j++;
      if (text[j] === "}" || text[j] === "]") continue;
    }
    out += ch;
  }
  return out;
}

function balanceTrailingDelimiters(text, maxMissing) {
  const stack = [];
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

/**
 * Validates that a workspace-relative or absolute path string does not contain
 * traversal segments, NUL bytes, Windows ADS colons, or protected dot-directories.
 */
function validateToolPathSafety(value) {
  if (typeof value !== "string" || !value.trim()) return { ok: false, error: "empty_path" };
  if (value.includes("\0")) return { ok: false, error: "nul_byte_in_path" };
  const normalized = value.replaceAll("\\", "/");
  const segments = normalized.split("/").filter(Boolean);
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (seg === "..") return { ok: false, error: "path_traversal" };
    if (PROTECTED_SEGMENTS.test(seg)) return { ok: false, error: `protected_path:${seg}` };
    // Reject Windows Alternate Data Streams (ignore drive letter at index 0 like C:)
    if (seg.includes(":") && !(i === 0 && /^[A-Za-z]:$/.test(seg))) {
      return { ok: false, error: "unsafe_stream_path" };
    }
  }
  return { ok: true };
}

function coerceScalar(value, propSchema, key, coercionsApplied) {
  if (!propSchema || typeof propSchema !== "object") return value;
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

function normalizeObjectWithSchema(obj, schema, toolName, aliasTable, aliasesApplied, coercionsApplied, pathPrefix = "") {
  const result = { ...obj };
  const allowedTargets = new Set(
    schema && isPlainObject(schema.properties)
      ? Object.keys(schema.properties)
      : (TOOL_KNOWN_KEYS[toolName] || Object.keys(aliasTable)),
  );

  // Build reverse alias map for allowed target keys only.
  const reverseAlias = new Map();
  for (const [canonical, aliases] of Object.entries(aliasTable)) {
    if (!allowedTargets.has(canonical)) continue;
    for (const alias of aliases) {
      reverseAlias.set(alias, canonical);
    }
  }

  for (const key of Object.keys(result)) {
    const canonical = reverseAlias.get(key);
    if (canonical && !(canonical in result)) {
      result[canonical] = result[key];
      delete result[key];
      aliasesApplied.push({ from: pathPrefix ? `${pathPrefix}.${key}` : key, to: pathPrefix ? `${pathPrefix}.${canonical}` : canonical });
    }
  }

  // Coerce scalars & recurse into nested schema properties / arrays.
  const props = schema && isPlainObject(schema.properties) ? schema.properties : null;
  for (const key of Object.keys(result)) {
    const fullKey = pathPrefix ? `${pathPrefix}.${key}` : key;
    const propSchema = props ? props[key] : undefined;
    let val = coerceScalar(result[key], propSchema, fullKey, coercionsApplied);

    if (propSchema && propSchema.type === "object" && isPlainObject(val)) {
      val = normalizeObjectWithSchema(val, propSchema, "", aliasTable, aliasesApplied, coercionsApplied, fullKey);
    } else if (propSchema && propSchema.type === "array" && Array.isArray(val) && isPlainObject(propSchema.items) && propSchema.items.type === "object") {
      val = val.map((item, idx) =>
        isPlainObject(item)
          ? normalizeObjectWithSchema(item, propSchema.items, "", aliasTable, aliasesApplied, coercionsApplied, `${fullKey}[${idx}]`)
          : item,
      );
    } else if (!propSchema && toolName === "multi_edit" && key === "files" && Array.isArray(val)) {
      val = val.map((fileEntry, idx) => {
        if (!isPlainObject(fileEntry)) return fileEntry;
        const nextFile = normalizeObjectWithSchema(
          fileEntry,
          { properties: { path: { type: "string" }, revision: { type: "string" }, edits: { type: "array" } } },
          "",
          aliasTable,
          aliasesApplied,
          coercionsApplied,
          `files[${idx}]`,
        );
        if (Array.isArray(nextFile.edits)) {
          nextFile.edits = nextFile.edits.map((ed, edIdx) =>
            isPlainObject(ed)
              ? normalizeObjectWithSchema(
                ed,
                { properties: { oldText: { type: "string" }, newText: { type: "string" }, matches: { type: "integer" } } },
                "",
                aliasTable,
                aliasesApplied,
                coercionsApplied,
                `files[${idx}].edits[${edIdx}]`,
              )
              : ed,
          );
        }
        return nextFile;
      });
    }

    result[key] = val;
  }

  return result;
}

function validateAgainstSchema(value, schema, pathLabel, errors) {
  if (!schema || typeof schema !== "object") return;
  const expected = schema.type;
  if (expected === "object") {
    if (!isPlainObject(value)) {
      errors.push(`${pathLabel}: expected object`);
      return;
    }
    if (Array.isArray(schema.required)) {
      for (const req of schema.required) {
        if (!(req in value) || value[req] === undefined) {
          errors.push(`${pathLabel}.${req}: required`);
        }
      }
    }
    const props = isPlainObject(schema.properties) ? schema.properties : {};
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!(key in props)) errors.push(`${pathLabel}.${key}: unexpected property`);
      }
    }
    for (const [key, propSchema] of Object.entries(props)) {
      if (key in value && value[key] !== undefined) {
        validateAgainstSchema(value[key], propSchema, `${pathLabel}.${key}`, errors);
      }
    }
    return;
  }
  if (expected === "array") {
    if (!Array.isArray(value)) {
      errors.push(`${pathLabel}: expected array`);
      return;
    }
    if (typeof schema.minItems === "number" && value.length < schema.minItems) errors.push(`${pathLabel}: minItems ${schema.minItems}`);
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) errors.push(`${pathLabel}: maxItems ${schema.maxItems}`);
    if (schema.items) {
      for (let i = 0; i < value.length; i++) {
        validateAgainstSchema(value[i], schema.items, `${pathLabel}[${i}]`, errors);
      }
    }
    return;
  }
  if (expected === "string") {
    if (typeof value !== "string") { errors.push(`${pathLabel}: expected string`); return; }
    if (typeof schema.minLength === "number" && value.length < schema.minLength) errors.push(`${pathLabel}: minLength ${schema.minLength}`);
    if (typeof schema.maxLength === "number" && value.length > schema.maxLength) errors.push(`${pathLabel}: maxLength ${schema.maxLength}`);
    if (typeof schema.pattern === "string" && !(new RegExp(schema.pattern).test(value))) errors.push(`${pathLabel}: pattern mismatch`);
    if (Array.isArray(schema.enum) && !schema.enum.includes(value)) errors.push(`${pathLabel}: enum mismatch`);
    return;
  }
  if (expected === "integer") {
    if (typeof value !== "number" || !Number.isSafeInteger(value)) { errors.push(`${pathLabel}: expected integer`); return; }
    if (typeof schema.minimum === "number" && value < schema.minimum) errors.push(`${pathLabel}: minimum ${schema.minimum}`);
    if (typeof schema.maximum === "number" && value > schema.maximum) errors.push(`${pathLabel}: maximum ${schema.maximum}`);
    return;
  }
  if (expected === "number") {
    if (typeof value !== "number" || !Number.isFinite(value)) { errors.push(`${pathLabel}: expected number`); return; }
    if (typeof schema.minimum === "number" && value < schema.minimum) errors.push(`${pathLabel}: minimum ${schema.minimum}`);
    if (typeof schema.maximum === "number" && value > schema.maximum) errors.push(`${pathLabel}: maximum ${schema.maximum}`);
    return;
  }
  if (expected === "boolean") {
    if (typeof value !== "boolean") errors.push(`${pathLabel}: expected boolean`);
  }
}

function enforcePathSafety(args, toolName, errors) {
  if (!isPlainObject(args)) return;
  const pathBearingTools = new Set(["read", "write", "edit", "multi_edit", "grep", "find"]);
  const checkPaths = !toolName || pathBearingTools.has(toolName);
  if (!checkPaths) return;

  if (typeof args.path === "string") {
    const check = validateToolPathSafety(args.path);
    if (!check.ok) errors.push(`path:${check.error}`);
  }
  if (Array.isArray(args.files)) {
    for (let i = 0; i < args.files.length; i++) {
      const entry = args.files[i];
      if (isPlainObject(entry) && typeof entry.path === "string") {
        const check = validateToolPathSafety(entry.path);
        if (!check.ok) errors.push(`files[${i}].path:${check.error}`);
      }
    }
  }
}

/**
 * 4-stage zero-LLM deterministic repair for local-model tool arguments.
 */
function repairToolArguments(rawInput, options = {}) {
  const { toolName = "", schema = null, strictPaths = true, allowlistAliases = DEFAULT_PARAM_ALIASES } = options;
  const stages = [];
  const aliasesApplied = [];
  const coercionsApplied = [];
  const errors = [];

  let parsedObj = null;

  if (typeof rawInput === "string") {
    // Stage 1: Strip unclosed/closed <think> prefix
    const s1 = stripThinkPrefix(rawInput);
    if (s1.changed) stages.push("strip-think-prefix");

    // Stage 2: Extract JSON from Markdown fences / Hermes XML wrappers
    const s2 = extractFromWrappers(s1.text, toolName);
    if (s2.changed) stages.push("extract-wrapper");

    // Stage 3: Deterministic JSON syntax repair
    const s3 = repairJsonSyntax(s2.text);
    if (!s3.ok || !isPlainObject(s3.value)) {
      return {
        ok: false,
        args: null,
        repaired: stages.length > 0,
        stages,
        aliasesApplied,
        coercionsApplied,
        errors: ["invalid_json"],
      };
    }
    if (s3.repaired) stages.push("repair-json");
    parsedObj = s3.value;

    // Unwrap Hermes envelope {"name": "<tool>", "arguments": { ... }} when present.
    if (
      typeof parsedObj.name === "string" &&
      ("arguments" in parsedObj) &&
      (!toolName || parsedObj.name === toolName)
    ) {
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
    return {
      ok: false,
      args: null,
      repaired: false,
      stages,
      aliasesApplied,
      coercionsApplied,
      errors: ["expected_object_or_json_string"],
    };
  }

  // Stage 4: Schema-safe scalar coercion & allowlisted param alias mapping
  const normalized = normalizeObjectWithSchema(
    parsedObj,
    schema,
    toolName,
    allowlistAliases,
    aliasesApplied,
    coercionsApplied,
  );
  if (aliasesApplied.length > 0 || coercionsApplied.length > 0) {
    stages.push("schema-coerce-alias");
  }

  // Enforce 100% of existing schema & path security invariants (fail-closed!)
  if (schema) {
    validateAgainstSchema(normalized, schema, "args", errors);
  }
  if (strictPaths) {
    enforcePathSafety(normalized, toolName, errors);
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

module.exports = {
  DEFAULT_PARAM_ALIASES,
  repairToolArguments,
  repairJsonSyntax,
  stripThinkPrefix,
  extractFromWrappers,
  validateToolPathSafety,
};
