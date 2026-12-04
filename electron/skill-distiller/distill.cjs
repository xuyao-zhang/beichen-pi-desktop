"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { manifest, snapshot, exportPack, skillName } = require("../skill-library/format.cjs");

const ANSI_RE = /\u001b\[[0-9;]*[a-zA-Z]/g;
const VERIFY_CMD_RE = /\b(npm\s+(?:test|run\s+(?:test|typecheck|build|lint|check|verify))|npx\s+(?:vitest|jest|tsc|playwright|eslint)|node\s+--test|pytest|cargo\s+test|go\s+test|pnpm\s+(?:test|typecheck|build)|yarn\s+(?:test|build))\b/i;
const ERROR_SIGNAL_RE = /\b(error|failed|failure|exception|enoent|eacces|typeerror|syntaxerror|referenceerror|assertionerror|exit code [1-9]\d*|exited with [1-9]\d*|not ok \d|fail\b|cannot find|unexpected token|ts\d{4}:)/i;
const SUCCESS_SIGNAL_RE = /\b(pass|passed|0 failed|# fail 0|tests? passed|ok\b|exit code 0|succeeded|done in|built in)\b/i;
const TEST_FILE_RE = /(?:^|[\\/])(?:tests?|__tests__|spec)[\\/]|(?:\.(?:test|spec)\.[a-z0-9]+)$/i;
const MAX_PREVIEW_CHARS = 180;

function stripAnsi(text) {
  return typeof text === "string" ? text.replace(ANSI_RE, "") : "";
}

function estimateTokens(text) {
  if (!text) return 0;
  const raw = typeof text === "string" ? text : JSON.stringify(text);
  const bytes = Buffer.byteLength(raw, "utf8");
  return Math.max(1, Math.ceil(bytes / 3.6));
}

function cleanSingleLine(text, maxChars = MAX_PREVIEW_CHARS) {
  return stripAnsi(String(text ?? ""))
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim()
    .slice(0, maxChars);
}

function yamlSafeScalar(text) {
  const cleaned = cleanSingleLine(text, 260)
    .replace(/["\\]/g, "'")
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
    .trim();
  return `"${cleaned || "Reusable workflow skill distilled from verified session"}"`;
}

function toSkillSlug(input, fallback = "verified-workflow") {
  const normalized = String(input ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-");
  let raw = normalized;
  if (raw.length > 44) {
    const cut = raw.slice(0, 44);
    const lastHyphen = cut.lastIndexOf("-");
    raw = (lastHyphen >= 16 ? cut.slice(0, lastHyphen) : cut).replace(/-+$/g, "");
  }
  if (raw && skillName(raw)) return raw;
  const hash = createHash("sha256").update(String(input ?? fallback)).digest("hex").slice(0, 6);
  const candidate = `${fallback}-${hash}`.slice(0, 64);
  return skillName(candidate) ? candidate : "verified-workflow";
}

function textFromContent(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts = [];
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    if ((block.type === "text" || block.type === "input_text" || block.type === "output_text") && typeof block.text === "string") {
      parts.push(block.text);
    }
  }
  return parts.join("\n");
}

/**
 * Parse a Pi JSONL session string, file path, or pre-parsed array of entries/messages
 * into an ordered active-branch record list plus the original raw byte/token footprint.
 */
function parseTrajectorySource(source) {
  let rawText = "";
  let rawRecords = [];

  if (typeof source === "string") {
    const trimmed = source.trim();
    if (!trimmed.includes("\n") && !trimmed.startsWith("{") && !trimmed.startsWith("[") && fs.existsSync(trimmed)) {
      rawText = fs.readFileSync(trimmed, "utf8");
    } else {
      rawText = source;
    }
    const lines = rawText.split(/\r?\n/);
    for (const line of lines) {
      const clean = line.replace(/^\ufeff/, "").trim();
      if (!clean) continue;
      try {
        const parsed = JSON.parse(clean);
        if (parsed && typeof parsed === "object") rawRecords.push(parsed);
      } catch {
        // Ignore truncated trailing JSONL line during active write.
      }
    }
  } else if (Array.isArray(source)) {
    rawRecords = source.filter((item) => item && typeof item === "object");
    rawText = rawRecords.map((item) => JSON.stringify(item)).join("\n");
  } else if (source && typeof source === "object" && Array.isArray(source.entries)) {
    rawRecords = source.entries.filter((item) => item && typeof item === "object");
    rawText = source.rawText || rawRecords.map((item) => JSON.stringify(item)).join("\n");
  }

  let sessionHeader = null;
  const entryList = [];
  for (const item of rawRecords) {
    if (item.type === "session") {
      sessionHeader = item;
      continue;
    }
    if (item.type === "message" && item.message) {
      entryList.push(item);
    } else if (typeof item.role === "string") {
      entryList.push({ type: "message", id: item.id, parentId: item.parentId, message: item });
    }
  }

  // Follow the active leaf branch when parentId tree links exist.
  let ordered = entryList;
  const byId = new Map();
  for (const entry of entryList) {
    if (typeof entry.id === "string" && entry.id) byId.set(entry.id, entry);
  }
  const hasLinks = entryList.some((entry) => typeof entry.parentId === "string" && byId.has(entry.parentId));
  if (hasLinks && entryList.length > 1) {
    const leaf = entryList[entryList.length - 1];
    const chain = [];
    const seen = new Set();
    let cursor = leaf;
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor);
      chain.push(cursor);
      cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
    }
    if (chain.length >= 2) ordered = chain.reverse();
  }

  const rawTokens = estimateTokens(rawText || JSON.stringify(ordered));
  return {
    sessionId: sessionHeader?.id || "session",
    cwd: sessionHeader?.cwd || "",
    entries: ordered,
    rawTokens,
    rawBytes: Buffer.byteLength(rawText || "", "utf8"),
  };
}

function classifyToolKind(toolName, args) {
  const name = String(toolName || "").toLowerCase();
  const cmd = extractCommand(args);
  if (/(?:write|edit|patch|multi_edit|replace|create_file|apply_patch)/.test(name)) return "edit";
  if (/(?:read|view|cat|grep|find|search|glob|list|ls|tree|outline|symbol)/.test(name)) return "inspect";
  if (/(?:bash|powershell|shell|exec|terminal|run|command)/.test(name)) {
    if (VERIFY_CMD_RE.test(cmd)) return "verify";
    if (/^\s*(?:git\s+(?:status|diff|log|show)|ls|dir|rg|fd|grep|cat|Get-ChildItem|Get-Content|Select-String)\b/i.test(cmd)) return "inspect";
    return "command";
  }
  return "other";
}

function extractTargetPath(args) {
  if (!args || typeof args !== "object") return "";
  for (const key of ["path", "filePath", "file_path", "target", "file", "filename"]) {
    if (typeof args[key] === "string" && args[key].trim()) return args[key].trim();
  }
  if (Array.isArray(args.edits) && args.edits[0] && typeof args.edits[0].path === "string") {
    return args.edits[0].path.trim();
  }
  return "";
}

function extractCommand(args) {
  if (!args || typeof args !== "object") return "";
  for (const key of ["command", "cmd", "script"]) {
    if (typeof args[key] === "string" && args[key].trim()) return args[key].trim();
  }
  return "";
}

function normalizeRelativePath(filePath, cwd) {
  const cleaned = String(filePath || "").trim().replace(/^["']|["']$/g, "");
  if (!cleaned) return "";
  if (cwd) {
    const normCwd = cwd.replace(/[\\/]+$/, "").replace(/\\/g, "/");
    const normFile = cleaned.replace(/\\/g, "/");
    if (normFile.toLowerCase().startsWith(normCwd.toLowerCase() + "/")) {
      return normFile.slice(normCwd.length + 1);
    }
  }
  return cleaned.replace(/\\/g, "/").replace(/^\.\//, "");
}

function detectToolFailure(msg, outputText) {
  if (!msg) return false;
  if (msg.isError === true || msg.status === "error") return true;
  if (typeof msg.exitCode === "number" && msg.exitCode !== 0) return true;
  const head = stripAnsi(outputText).slice(0, 1500);
  if (/exit(?:ed with)? code[:\s]+([1-9]\d*)/i.test(head)) return true;
  if (/^error[:\s]/im.test(head) && !SUCCESS_SIGNAL_RE.test(head)) return true;
  if (/\b(?:AssertionError|TypeError|SyntaxError|ReferenceError|ENOENT|patch failed|hunk failed|not found|FAIL\s)/i.test(head)) {
    if (/# fail 0\b|0 failed\b/i.test(head)) return false;
    return true;
  }
  return false;
}

function summarizeErrorRootCause(outputText, toolName, target) {
  const clean = stripAnsi(String(outputText || ""));
  const lines = clean
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !/^at\s+\S+\s*\(/.test(line) && !/^node:internal/.test(line));
  const errorLine = lines.find((line) => ERROR_SIGNAL_RE.test(line)) || lines[0] || `${toolName} failed`;
  const compact = cleanSingleLine(errorLine, 140);
  if (target && !compact.includes(target)) return `${compact} (${target})`;
  return compact;
}

/**
 * Extract structured user goal, tool steps (with paired outputs & errors), and final assistant summary.
 */
function extractTrajectoryEvents(parsed, options = {}) {
  const cwd = options.cwd || parsed.cwd || "";
  const userPrompts = [];
  const toolCalls = [];
  const callById = new Map();
  let lastAssistantText = "";
  let turnId = "";

  for (let i = 0; i < parsed.entries.length; i++) {
    const entry = parsed.entries[i];
    const msg = entry.message || {};
    const role = msg.role;
    if (entry.id) turnId = entry.id;

    if (role === "user") {
      const text = textFromContent(msg.content).trim();
      if (text) userPrompts.push(text);
      continue;
    }

    if (role === "assistant") {
      const text = textFromContent(msg.content).trim();
      if (text) lastAssistantText = text;
      const blocks = Array.isArray(msg.content) ? msg.content : [];
      for (const block of blocks) {
        if (!block || typeof block !== "object") continue;
        if (block.type === "toolCall" || block.type === "tool_use") {
          const id = block.id || `call-${toolCalls.length + 1}`;
          const name = block.name || "tool";
          const args = block.arguments ?? block.input ?? {};
          const rawTarget = extractTargetPath(args);
          const target = normalizeRelativePath(rawTarget, cwd);
          const command = extractCommand(args);
          const kind = classifyToolKind(name, args);
          const record = {
            index: toolCalls.length,
            id,
            name,
            kind,
            args,
            target,
            command,
            output: "",
            failed: false,
            errorSummary: "",
            exitCode: undefined,
            resolved: false,
          };
          toolCalls.push(record);
          callById.set(id, record);
        }
      }
      continue;
    }

    if (role === "toolResult" || role === "tool") {
      const callId = msg.toolCallId || msg.tool_use_id || "";
      const targetCall = (callId && callById.get(callId)) || [...toolCalls].reverse().find((c) => !c.output && !c.failed);
      const output = textFromContent(msg.content) || (typeof msg.output === "string" ? msg.output : "");
      if (targetCall) {
        targetCall.output = output;
        targetCall.exitCode = typeof msg.exitCode === "number" ? msg.exitCode : undefined;
        targetCall.failed = detectToolFailure(msg, output);
        if (targetCall.failed) {
          targetCall.errorSummary = summarizeErrorRootCause(output, targetCall.name, targetCall.target || targetCall.command);
        }
      }
      continue;
    }

    if (role === "bashExecution") {
      const command = String(msg.command || "").trim();
      const output = String(msg.output || "");
      const kind = VERIFY_CMD_RE.test(command) ? "verify" : "command";
      const failed = detectToolFailure(msg, output);
      toolCalls.push({
        index: toolCalls.length,
        id: entry.id || `bash-${toolCalls.length + 1}`,
        name: "bash",
        kind,
        args: { command },
        target: "",
        command,
        output,
        failed,
        errorSummary: failed ? summarizeErrorRootCause(output, "bash", command) : "",
        exitCode: typeof msg.exitCode === "number" ? msg.exitCode : (failed ? 1 : 0),
        resolved: false,
      });
    }
  }

  return {
    cwd,
    sessionId: options.sessionId || parsed.sessionId || "session",
    turnId: turnId || `turn-${parsed.entries.length}`,
    userGoal: userPrompts[0] || "",
    followUpPrompts: userPrompts.slice(1),
    toolCalls,
    lastAssistantText,
    rawTokens: parsed.rawTokens,
  };
}

/**
 * Deterministic Stage 1 Causal Pruning + Pitfall Extraction + AWM Parameterization.
 */
function buildParameterizer(events) {
  const parameters = [];
  const replacements = [];
  const seenValues = new Set();

  const addParam = (placeholder, label, value) => {
    if (!value || value.length < 3 || seenValues.has(value)) return;
    seenValues.add(value);
    parameters.push({ placeholder, label, example: value });
    replacements.push([value, placeholder]);
  };

  if (events.cwd) {
    const posixCwd = events.cwd.replace(/[\\/]+$/, "").replace(/\\/g, "/");
    const winCwd = events.cwd.replace(/[\\/]+$/, "").replace(/\//g, "\\");
    addParam("{{workspace_root}}", "Workspace root directory", posixCwd);
    if (winCwd !== posixCwd) replacements.push([winCwd, "{{workspace_root}}"]);
  }

  const editTargets = [];
  const testTargets = [];
  const verifyCommands = [];

  for (const call of events.toolCalls) {
    if (call.failed) continue;
    if (call.kind === "edit" && call.target) {
      if (TEST_FILE_RE.test(call.target)) {
        if (!testTargets.includes(call.target)) testTargets.push(call.target);
      } else if (!editTargets.includes(call.target)) {
        editTargets.push(call.target);
      }
    }
    if (call.kind === "verify" && call.command && !verifyCommands.includes(call.command)) {
      verifyCommands.push(call.command);
    }
  }

  // Fallback: if no non-test edits, use read targets for {{target_file}}.
  if (!editTargets.length) {
    for (const call of events.toolCalls) {
      if (!call.failed && call.target && !TEST_FILE_RE.test(call.target)) {
        editTargets.push(call.target);
        break;
      }
    }
  }

  if (editTargets[0]) addParam("{{target_file}}", "Primary file to inspect or update", editTargets[0]);
  if (editTargets[1]) addParam("{{secondary_file}}", "Secondary companion file", editTargets[1]);
  if (testTargets[0]) addParam("{{test_file}}", "Test file verifying the change", testTargets[0]);
  if (verifyCommands[0]) addParam("{{verify_cmd}}", "Verification command", verifyCommands[0]);

  // Sort longest values first so partial overlaps never corrupt placeholders.
  replacements.sort((a, b) => b[0].length - a[0].length);

  const apply = (text) => {
    let result = String(text || "");
    for (const [literal, placeholder] of replacements) {
      if (!literal) continue;
      result = result.split(literal).join(placeholder);
    }
    return result;
  };

  return { parameters, apply, primaryVerifyCmd: verifyCommands[0] || "" };
}

function pruneAndExtractCausalDag(events, param) {
  const kept = [];
  const pitfalls = [];
  const seenReads = new Set();
  const seenVerify = new Set();
  const seenPitfalls = new Set();
  let prunedRetries = 0;

  // Determine which failed steps were later succeeded by a same-kind / same-target / verification call.
  const succeededLater = (idx, call) => {
    for (let j = idx + 1; j < events.toolCalls.length; j++) {
      const next = events.toolCalls[j];
      if (next.failed) continue;
      if (call.target && next.target === call.target) return true;
      if (call.kind === next.kind) return true;
      if (next.kind === "verify") return true;
    }
    return false;
  };

  for (let i = 0; i < events.toolCalls.length; i++) {
    const call = events.toolCalls[i];
    if (call.failed) {
      prunedRetries += 1;
      const resolved = succeededLater(i, call);
      call.resolved = resolved;
      const symptom = param.apply(cleanSingleLine(call.errorSummary || `${call.name} failed`, 130));
      const key = symptom.toLowerCase();
      if (symptom && !seenPitfalls.has(key)) {
        seenPitfalls.add(key);
        const avoidance = buildPitfallAdvice(call, symptom, param, resolved);
        pitfalls.push({ symptom, avoidance, tool: call.name });
      }
      continue;
    }

    const pTarget = param.apply(call.target || call.command || call.name);
    if (call.kind === "inspect") {
      const readKey = `${call.name}:${pTarget}`;
      if (seenReads.has(readKey)) {
        prunedRetries += 1;
        continue;
      }
      seenReads.add(readKey);
      // Cap noisy inspect steps to the first 3 distinct files/searches so the skill stays concise.
      if (kept.filter((s) => s.kind === "inspect").length >= 3) {
        prunedRetries += 1;
        continue;
      }
      kept.push({
        kind: "inspect",
        target: pTarget,
        summary: `Inspect \`${pTarget}\` to verify existing contracts and edge cases`,
      });
      continue;
    }

    if (call.kind === "edit") {
      const existingEdit = kept.find((s) => s.kind === "edit" && s.target === pTarget);
      if (existingEdit) {
        prunedRetries += 1;
        continue;
      }
      kept.push({
        kind: "edit",
        target: pTarget,
        summary: `Apply focused changes to \`${pTarget}\` preserving existing interfaces`,
      });
      continue;
    }

    if (call.kind === "verify") {
      const cmdKey = pTarget;
      if (seenVerify.has(cmdKey)) {
        prunedRetries += 1;
        continue;
      }
      seenVerify.add(cmdKey);
      kept.push({
        kind: "verify",
        target: pTarget,
        summary: `Run verification via \`${pTarget}\` and confirm zero failures`,
      });
      continue;
    }

    if (kept.length < 8) {
      kept.push({
        kind: call.kind,
        target: pTarget,
        summary: `Execute \`${pTarget}\` and confirm clean completion`,
      });
    } else {
      prunedRetries += 1;
    }
  }

  return {
    steps: kept.map((step, idx) => ({ ...step, index: idx + 1 })),
    pitfalls: pitfalls.slice(0, 5),
    prunedRetries,
  };
}

function buildPitfallAdvice(call, symptom, param, resolved) {
  const lower = symptom.toLowerCase();
  if (/crlf|line ending|whitespace|indent|match|hunk|patch/.test(lower)) {
    return "Verify exact line endings and surrounding context before editing to avoid patch mismatch.";
  }
  if (/enoent|no such file|not found|cannot find module/.test(lower)) {
    return "Confirm exact file path and imports before running edits or tests.";
  }
  if (/typeerror|ts\d{4}|syntaxerror|unexpected token/.test(lower)) {
    return "Run typecheck after edits and check exported signatures before finalizing.";
  }
  if (/assertionerror|expected|fail/.test(lower)) {
    return "Re-read failing assertion details and align edge-case return values before re-running verification.";
  }
  const target = param.apply(call.target || call.command || call.name);
  return resolved
    ? `Avoid repeating failure on \`${target}\`: verify preconditions before retrying.`
    : `Check \`${target}\` output carefully and validate inputs before execution.`;
}

function deriveTitleAndDescription(events, param, locale) {
  const goal = cleanSingleLine(events.userGoal, 110);
  const parameterizedGoal = cleanSingleLine(param.apply(goal), 110);
  const isZh = locale === "zh";

  let title = "";
  if (goal) {
    title = goal.replace(/^\/plan\s+/i, "").replace(/^(?:please|帮我|请)\s*/i, "").trim().slice(0, 64);
  }
  if (!title) {
    title = isZh ? "多步骤验证工作流技能" : "Verified multi-step workflow playbook";
  }

  let description = "";
  if (isZh) {
    description = parameterizedGoal
      ? `可复用工作流：${parameterizedGoal}（含避坑规则与验证步骤）`
      : "从已验证的多步会话提炼的可复用工作流技能，包含参数、步骤与避坑规则。";
  } else {
    description = parameterizedGoal
      ? `Reusable workflow for: ${parameterizedGoal} (with pitfalls and verification).`
      : "Reusable multi-step workflow distilled from a verified session, with parameters, pitfalls, and verification.";
  }

  return { title, description: description.slice(0, 240) };
}

function renderSkillMarkdown({ slug, title, description, steps, pitfalls, parameters, verifyCmd, locale }) {
  const isZh = locale === "zh";
  const lines = [
    "---",
    `name: ${slug}`,
    `description: ${yamlSafeScalar(description)}`,
    "user-invocable: true",
    "---",
    "",
    `# ${cleanSingleLine(title, 90)}`,
    "",
  ];

  if (isZh) {
    lines.push("## 适用场景");
    lines.push(description);
    lines.push("");

    if (parameters.length) {
      lines.push("## 可复用参数");
      for (const item of parameters) {
        lines.push(`- \`${item.placeholder}\`：${item.label}（示例：\`${cleanSingleLine(item.example, 64)}\`）`);
      }
      lines.push("");
    }

    lines.push("## 执行步骤");
    if (steps.length) {
      for (const step of steps) {
        lines.push(`${step.index}. ${localizeStepZh(step)}`);
      }
    } else {
      lines.push("1. 读取目标上下文并确认约束。");
      lines.push("2. 实施最小改动并运行验证命令。");
    }
    lines.push("");

    lines.push("## 避坑规则");
    if (pitfalls.length) {
      for (const pitfall of pitfalls) {
        lines.push(`- 避免：${pitfall.symptom} — ${localizePitfallZh(pitfall)}`);
      }
    } else {
      lines.push("- 编辑前先核实文件路径、类型签名与边界条件，避免重复试错。");
    }
    lines.push("");

    lines.push("## 验证方式");
    lines.push(verifyCmd ? `- 执行 \`${verifyCmd}\` 并确认退出码为 0。` : "- 运行相关单元测试与类型检查并确认全部通过。");
  } else {
    lines.push("## When to use");
    lines.push(description);
    lines.push("");

    if (parameters.length) {
      lines.push("## Parameters");
      for (const item of parameters) {
        lines.push(`- \`${item.placeholder}\`: ${item.label} (e.g. \`${cleanSingleLine(item.example, 64)}\`)`);
      }
      lines.push("");
    }

    lines.push("## Playbook steps");
    if (steps.length) {
      for (const step of steps) {
        lines.push(`${step.index}. ${step.summary}.`);
      }
    } else {
      lines.push("1. Inspect the relevant files and confirm constraints.");
      lines.push("2. Apply focused edits and run verification.");
    }
    lines.push("");

    lines.push("## Pitfalls to avoid");
    if (pitfalls.length) {
      for (const pitfall of pitfalls) {
        lines.push(`- Avoid: ${pitfall.symptom} — ${pitfall.avoidance}`);
      }
    } else {
      lines.push("- Verify target paths, types, and edge cases before applying edits to prevent retry loops.");
    }
    lines.push("");

    lines.push("## Verification");
    lines.push(verifyCmd ? `- Run \`${verifyCmd}\` and confirm exit code 0.` : "- Run relevant unit tests and typecheck and confirm zero failures.");
  }

  return lines.join("\n").trim() + "\n";
}

function localizeStepZh(step) {
  if (step.kind === "inspect") return `检查 \`${step.target}\`，确认现有接口与边界条件。`;
  if (step.kind === "edit") return `更新 \`${step.target}\`，保持接口兼容并完成目标改动。`;
  if (step.kind === "verify") return `运行验证命令 \`${step.target}\` 并确认零失败。`;
  return `执行 \`${step.target}\` 并确认结果正常。`;
}

function localizePitfallZh(pitfall) {
  const lower = pitfall.symptom.toLowerCase();
  if (/crlf|line ending|whitespace|indent|match|hunk|patch/.test(lower)) {
    return "编辑前先核对换行符与上下文锚点，防止补丁匹配失败。";
  }
  if (/enoent|no such file|not found|cannot find module/.test(lower)) {
    return "改动或执行前先确认文件路径与导入模块存在。";
  }
  if (/typeerror|ts\d{4}|syntaxerror|unexpected token/.test(lower)) {
    return "编辑后及时核对类型定义与语法完整性。";
  }
  if (/assertionerror|expected|fail/.test(lower)) {
    return "对照失败断言检查边界返回值后再重新验证。";
  }
  return "先核查前置条件再执行，避免重复失败循环。";
}

async function validateSkillMarkdown(slug, markdown) {
  const errors = [];
  const cleanSlug = String(slug || "").trim();
  if (!skillName(cleanSlug)) {
    errors.push("skill_name_invalid");
    return { valid: false, errors };
  }
  const bytes = Buffer.from(String(markdown || ""), "utf8");
  try {
    const parsedManifest = await manifest(bytes, cleanSlug);
    const snap = await snapshot(cleanSlug, [
      { path: "SKILL.md", executable: false, data: bytes.toString("base64") },
    ]);
    return {
      valid: true,
      errors: [],
      metadata: {
        name: parsedManifest.name,
        description: parsedManifest.description,
        modelVisible: parsedManifest.modelVisible,
        userInvocable: parsedManifest.userInvocable,
      },
      version: snap.version,
      bytes: snap.bytes,
    };
  } catch (error) {
    errors.push(error?.code || error?.message || "skill_manifest_invalid");
    return { valid: false, errors };
  }
}

async function buildSkillPack(slug, markdown) {
  const cleanSlug = String(slug || "").trim();
  const bytes = Buffer.from(String(markdown || ""), "utf8");
  const snap = await snapshot(cleanSlug, [
    { path: "SKILL.md", executable: false, data: bytes.toString("base64") },
  ]);
  const packBytes = exportPack([snap]);
  const packJson = packBytes.toString("utf8");
  const parsedPack = JSON.parse(packJson);
  return {
    snapshot: snap,
    packBytes,
    packJson,
    sha256: parsedPack.sha256,
    format: parsedPack.format,
    filename: `${cleanSlug}.beichen-skill-pack.json`,
  };
}

function evaluateTrajectoryEligibility(source, options = {}) {
  const parsed = parseTrajectorySource(source);
  const events = extractTrajectoryEvents(parsed, options);
  const totalToolCalls = events.toolCalls.length;
  const successfulCalls = events.toolCalls.filter((c) => !c.failed);
  const failedCalls = events.toolCalls.filter((c) => c.failed);
  const edits = successfulCalls.filter((c) => c.kind === "edit");
  const verifications = successfulCalls.filter((c) => c.kind === "verify");
  const lastCall = events.toolCalls[events.toolCalls.length - 1];
  const trailingUnresolvedError = Boolean(lastCall && lastCall.failed);

  const verified = verifications.length > 0 || (edits.length > 0 && !trailingUnresolvedError);
  const enoughSteps = totalToolCalls >= 3 || (edits.length >= 1 && verifications.length >= 1);
  const eligible = Boolean(enoughSteps && verified && !trailingUnresolvedError && events.userGoal);

  const locale = options.locale === "zh" ? "zh" : "en";
  const param = buildParameterizer(events);
  const dag = pruneAndExtractCausalDag(events, param);
  const { title } = deriveTitleAndDescription(events, param, locale);
  const suggestedSlug = toSkillSlug(options.slug || events.userGoal || title);

  const estDistilledTokens = Math.max(45, 70 + dag.steps.length * 16 + dag.pitfalls.length * 18);
  const estimatedCompressionRatio = Number(Math.max(1, events.rawTokens / estDistilledTokens).toFixed(1));

  let reason = "eligible";
  if (!events.userGoal) reason = "missing_goal";
  else if (!enoughSteps) reason = "too_few_steps";
  else if (trailingUnresolvedError) reason = "unresolved_error";
  else if (!verified) reason = "not_verified";

  return {
    eligible,
    reason,
    turnId: events.turnId,
    sessionId: events.sessionId,
    suggestedSlug,
    suggestedTitle: title,
    stepCount: totalToolCalls,
    prunedRetries: dag.prunedRetries || failedCalls.length,
    pitfallCount: dag.pitfalls.length,
    estimatedCompressionRatio,
    verified,
  };
}

async function distillTrajectory(source, options = {}) {
  const locale = options.locale === "zh" ? "zh" : "en";
  const parsed = parseTrajectorySource(source);
  const events = extractTrajectoryEvents(parsed, options);
  const param = buildParameterizer(events);
  const dag = pruneAndExtractCausalDag(events, param);
  const derived = deriveTitleAndDescription(events, param, locale);

  const title = cleanSingleLine(options.title || derived.title, 90) || derived.title;
  const description = cleanSingleLine(options.description || derived.description, 240) || derived.description;
  const slug = toSkillSlug(options.slug || title || events.userGoal);
  const verifyCmd = param.primaryVerifyCmd ? param.apply(param.primaryVerifyCmd) : "";

  const markdown = renderSkillMarkdown({
    slug,
    title,
    description,
    steps: dag.steps,
    pitfalls: dag.pitfalls,
    parameters: param.parameters,
    verifyCmd,
    locale,
  });

  const validation = await validateSkillMarkdown(slug, markdown);
  const distilledTokens = estimateTokens(markdown);
  const rawTokens = Math.max(events.rawTokens, distilledTokens);
  const compressionRatio = Number((rawTokens / Math.max(1, distilledTokens)).toFixed(1));

  let packInfo = null;
  if (validation.valid) {
    try {
      packInfo = await buildSkillPack(slug, markdown);
    } catch {
      packInfo = null;
    }
  }

  return {
    ok: validation.valid,
    slug,
    title,
    description,
    markdown,
    rawTokens,
    distilledTokens,
    compressionRatio,
    prunedRetries: dag.prunedRetries,
    totalToolCalls: events.toolCalls.length,
    keptSteps: dag.steps.length,
    steps: dag.steps,
    pitfalls: dag.pitfalls,
    parameters: param.parameters,
    validation,
    packJson: packInfo?.packJson,
    packSha256: packInfo?.sha256,
    packFilename: packInfo?.filename,
    sessionId: events.sessionId,
    turnId: events.turnId,
    polished: false,
  };
}

module.exports = {
  buildSkillPack,
  distillTrajectory,
  estimateTokens,
  evaluateTrajectoryEligibility,
  parseTrajectorySource,
  toSkillSlug,
  validateSkillMarkdown,
};
