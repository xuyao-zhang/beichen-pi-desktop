"use strict";

// Built-in offline Plugin Gallery, starter template scaffolder, and live manifest validator.
//
// Validation ALWAYS delegates to the real `electron/plugins/manifest.cjs` (`validateManifest`)
// so live JSON pointer diagnostics match the plugin host's exact security & schema rules.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { MANIFEST, PLUGIN_ID, RESERVED_PREFIX, LIMITS, unsafeName, validateManifest, within } = require("./manifest.cjs");

const VALID_KINDS = new Set(["theme", "command", "skill", "mcp"]);

function buildTemplateManifest(kind, { id, name, description } = {}) {
  const safeId = typeof id === "string" && PLUGIN_ID.test(id) && !id.startsWith(RESERVED_PREFIX)
    ? id
    : defaultIdForKind(kind);

  if (kind === "theme") {
    return {
      schemaVersion: 1,
      id: safeId,
      version: "1.0.0",
      name: name || { en: "Nordic Slate Theme", zh: "北欧石板主题" },
      description: description || {
        en: "High-contrast dark and paper themes tuned for long coding sessions.",
        zh: "为长时间编程调校的高对比度深浅色主题。",
      },
      contributes: {
        themes: [
          {
            id: "nordic-slate",
            label: { en: "Nordic Slate", zh: "北欧石板" },
            mode: "dark",
            tokens: {
              "--wb-canvas": "#14171c",
              "--wb-sidebar": "#101317",
              "--wb-panel": "#181c22",
              "--wb-raised": "#1e232b",
              "--wb-hover": "#262c36",
              "--wb-selected": "#2e3541",
              "--wb-border": "#2e3541",
              "--wb-strong-border": "#8894a8",
              "--wb-text": "#eef2f7",
              "--wb-muted": "#c2cad6",
              "--wb-meta": "#a9b3c4",
              "--wb-accent": "#e08a62",
              "--wb-accent-text": "#14171c",
              "--wb-code-bg": "#0e1115",
              "--wb-code-text": "#e5ebf4",
            },
          },
        ],
      },
    };
  }

  if (kind === "command") {
    return {
      schemaVersion: 1,
      id: safeId,
      version: "1.0.0",
      name: name || { en: "Review Checklist Commands", zh: "代码审查命令包" },
      description: description || {
        en: "Reusable slash commands and keyboard shortcuts for code reviews.",
        zh: "用于代码审查的可复用斜杠命令与快捷键。",
      },
      contributes: {
        commands: [
          {
            id: "review-checklist",
            title: { en: "Review Checklist", zh: "审查清单" },
            description: {
              en: "Run a structured correctness, security, and edge-case checklist.",
              zh: "按正确性、安全性与边界条件执行结构化审查。",
            },
            argumentHint: "<path-or-topic>",
            file: "commands/review-checklist.md",
          },
        ],
        keybindings: [
          {
            command: "review-checklist",
            key: "ctrl+shift+y",
          },
        ],
      },
    };
  }

  if (kind === "skill") {
    return {
      schemaVersion: 1,
      id: safeId,
      version: "1.0.0",
      name: name || { en: "Architecture Skill Bundle", zh: "架构设计技能包" },
      description: description || {
        en: "Declarative agent skill guidelines and reusable prompt templates.",
        zh: "声明式 Agent 技能说明与可复用提示模板。",
      },
      contributes: {
        skills: ["skills/starter"],
        promptTemplates: ["prompt-templates/starter"],
      },
    };
  }

  // kind === "mcp" (Workflow & MCP Starter)
  return {
    schemaVersion: 1,
    id: safeId,
    version: "1.0.0",
    name: name || { en: "Workflow & MCP Starter", zh: "工作流与 MCP 模板" },
    description: description || {
      en: "Workflow slash command, typed plugin settings, and a local MCP stdio starter.",
      zh: "工作流斜杠命令、类型化插件设置项与本地 MCP stdio 模板。",
    },
    capabilities: ["mcp.stdio"],
    contributes: {
      commands: [
        {
          id: "workflow-plan",
          title: { en: "Plan Workflow", zh: "规划工作流" },
          description: {
            en: "Break a goal into verifiable milestones and risk checks.",
            zh: "将目标拆解为可验证里程碑与风险检查项。",
          },
          argumentHint: "<goal>",
          file: "commands/workflow-plan.md",
        },
      ],
      settings: [
        {
          key: "mode",
          type: "enum",
          title: { en: "Workflow Depth", zh: "工作流深度" },
          description: { en: "Controls planning detail.", zh: "控制规划的细致程度。" },
          default: "balanced",
          enum: ["fast", "balanced", "thorough"],
        },
      ],
      mcpServers: [
        {
          id: "workflow-helper",
          command: "node",
          args: ["mcp/server.cjs"],
          env: {
            WORKFLOW_MODE: "${setting:mode}",
          },
        },
      ],
    },
  };
}

function defaultIdForKind(kind) {
  if (kind === "theme") return "my-theme-pack";
  if (kind === "command") return "my-command-pack";
  if (kind === "skill") return "my-skill-bundle";
  return "my-workflow-starter";
}

function buildCompanionFiles(kind, manifest) {
  const files = {};
  const addFile = (relPath, body) => {
    if (typeof relPath === "string" && isSafeRelativePath(relPath)) {
      files[relPath.replaceAll("\\", "/")] = body;
    }
  };

  if (kind === "command" || kind === "mcp") {
    const commands = Array.isArray(manifest?.contributes?.commands) ? manifest.contributes.commands : [];
    for (const cmd of commands) {
      if (cmd && typeof cmd.file === "string" && cmd.file.toLowerCase().endsWith(".md")) {
        addFile(
          cmd.file,
          kind === "mcp"
            ? "# Workflow Plan\n\nBreak down the requested goal `$ARGUMENTS` into:\n1. Clear scope and deliverables\n2. File ownership and interface boundaries\n3. Verification commands and edge-case checks\n"
            : "# Code Review Checklist\n\nInspect `$ARGUMENTS` for:\n- Correctness and error handling\n- Input validation and path safety\n- Test coverage and regressions\n",
        );
      }
    }
  }

  if (kind === "skill") {
    const skills = Array.isArray(manifest?.contributes?.skills) ? manifest.contributes.skills : ["skills/starter"];
    for (const dir of skills) {
      if (typeof dir === "string" && isSafeRelativePath(dir)) {
        addFile(
          `${dir.replace(/\/+$/, "")}/SKILL.md`,
          "---\nname: starter-skill\ndescription: Structured design and review checklist for complex changes.\n---\n\n# Starter Skill\n\n1. Read existing interfaces before editing.\n2. Keep changes minimal, modular, and strictly typed.\n3. Verify with targeted unit tests.\n",
        );
      }
    }
    const templates = Array.isArray(manifest?.contributes?.promptTemplates) ? manifest.contributes.promptTemplates : [];
    for (const dir of templates) {
      if (typeof dir === "string" && isSafeRelativePath(dir)) {
        addFile(
          `${dir.replace(/\/+$/, "")}/brief.md`,
          "# Implementation Brief\n\nSummarize goals, constraints, and acceptance criteria before writing code.\n",
        );
      }
    }
  }

  if (kind === "mcp") {
    addFile(
      "mcp/server.cjs",
      "\"use strict\";\n\n// Minimal MCP stdio starter server (JSON-RPC 2.0 over stdin/stdout).\nconst readline = require(\"node:readline\");\nconst rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });\nrl.on(\"line\", (line) => {\n  if (!line.trim()) return;\n  try {\n    const req = JSON.parse(line);\n    if (req.method === \"initialize\") {\n      process.stdout.write(JSON.stringify({ jsonrpc: \"2.0\", id: req.id, result: { protocolVersion: \"2024-11-05\", capabilities: { tools: {} }, serverInfo: { name: \"workflow-helper\", version: \"1.0.0\" } } }) + \"\\n\");\n    } else if (req.method === \"tools/list\") {\n      process.stdout.write(JSON.stringify({ jsonrpc: \"2.0\", id: req.id, result: { tools: [] } }) + \"\\n\");\n    } else if (req.id !== undefined) {\n      process.stdout.write(JSON.stringify({ jsonrpc: \"2.0\", id: req.id, result: {} }) + \"\\n\");\n    }\n  } catch {\n    // Ignore malformed lines.\n  }\n});\n",
    );
  }

  return files;
}

function isSafeRelativePath(value) {
  if (typeof value !== "string" || !value || value.length > 260 || value.includes("\0")) return false;
  const normalized = value.replaceAll("\\", "/");
  if (normalized.startsWith("/") || /^[a-zA-Z]:/.test(normalized) || /^[\\/]{2}/.test(value)) return false;
  const parts = normalized.split("/");
  if (parts.includes("..")) return false;
  if (parts.some((part) => part && part !== "." && unsafeName(part))) return false;
  return true;
}

/**
 * Curated offline built-in gallery with 4 starter templates.
 * Matches `PluginGalleryTemplate[]` in `src/global.d.ts`.
 */
function getPluginGallery() {
  const specs = [
    {
      id: "theme-pack",
      kind: "theme",
      name: "Theme Pack",
      nameZh: "主题包",
      description: "Custom Obsidian/Paper colour palette with verified WCAG contrast.",
      descriptionZh: "带有 WCAG 对比度校验的自定义界面配色主题包。",
    },
    {
      id: "command-pack",
      kind: "command",
      name: "Slash Command Pack",
      nameZh: "斜杠命令包",
      description: "Reusable Markdown slash commands with conflict-safe shortcuts.",
      descriptionZh: "可复用的 Markdown 斜杠命令与防冲突快捷键绑定。",
    },
    {
      id: "skill-bundle",
      kind: "skill",
      name: "Skill Bundle",
      nameZh: "技能包",
      description: "Structured SKILL.md agent instructions and prompt templates.",
      descriptionZh: "结构化的 SKILL.md 技能指令与提示词模板集合。",
    },
    {
      id: "workflow-starter",
      kind: "mcp",
      name: "Workflow & MCP Starter",
      nameZh: "工作流与 MCP 模板",
      description: "Workflow command, typed settings, and a local MCP stdio starter.",
      descriptionZh: "包含工作流命令、类型化设置项与本地 MCP stdio 服务模板。",
    },
  ];

  return specs.map((spec) => ({
    ...spec,
    manifestTemplate: JSON.stringify(buildTemplateManifest(spec.kind), null, 2),
  }));
}

/**
 * Materializes safe placeholder companion files in a temp directory so `validateManifest`
 * can validate the draft manifest's full schema, contrast, capabilities, and paths.
 * Unsafe or invalid-extension paths are intentionally NOT stubbed so `validateManifest`
 * reports their exact errors.
 */
function materializeDraftCompanions(tempDir, manifest) {
  const realRoot = fs.realpathSync.native(tempDir);
  const writeSafeFile = (relPath, content) => {
    if (!isSafeRelativePath(relPath)) return;
    const normalized = relPath.replaceAll("\\", "/");
    const target = path.resolve(realRoot, ...normalized.split("/").filter((p) => p && p !== "."));
    if (!within(realRoot, target) || target === realRoot) return;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (!fs.existsSync(target)) fs.writeFileSync(target, content, "utf8");
  };
  const writeSafeDir = (relPath, stubFile, content) => {
    if (!isSafeRelativePath(relPath)) return;
    const normalized = relPath.replaceAll("\\", "/");
    const target = path.resolve(realRoot, ...normalized.split("/").filter((p) => p && p !== "."));
    if (!within(realRoot, target) || target === realRoot) return;
    fs.mkdirSync(target, { recursive: true });
    if (stubFile) {
      const fileTarget = path.join(target, stubFile);
      if (within(realRoot, fileTarget) && !fs.existsSync(fileTarget)) {
        fs.writeFileSync(fileTarget, content, "utf8");
      }
    }
  };

  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) return;
  const contributes = manifest.contributes;
  if (!contributes || typeof contributes !== "object" || Array.isArray(contributes)) return;

  if (Array.isArray(contributes.commands)) {
    for (const cmd of contributes.commands) {
      if (cmd && typeof cmd.file === "string" && path.extname(cmd.file).toLowerCase() === ".md") {
        writeSafeFile(cmd.file, "# Starter command\n\nHandle `$ARGUMENTS`.\n");
      }
    }
  }
  if (Array.isArray(contributes.skills)) {
    for (const dir of contributes.skills) {
      if (typeof dir === "string") {
        writeSafeDir(dir, "SKILL.md", "---\nname: draft-skill\ndescription: Draft skill\n---\n\n# Draft Skill\n");
      }
    }
  }
  if (Array.isArray(contributes.promptTemplates)) {
    for (const dir of contributes.promptTemplates) {
      if (typeof dir === "string") {
        writeSafeDir(dir, "template.md", "# Draft Prompt Template\n");
      }
    }
  }
  if (Array.isArray(contributes.extensions)) {
    for (const ext of contributes.extensions) {
      if (ext && typeof ext.entry === "string" && [".ts", ".js", ".mjs", ".cjs"].includes(path.extname(ext.entry).toLowerCase())) {
        writeSafeFile(ext.entry, "export default function () {}\n");
      }
    }
  }
  if (typeof manifest.icon === "string" && manifest.icon.toLowerCase().endsWith(".svg")) {
    writeSafeFile(manifest.icon, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="8" fill="#000"/></svg>');
  }
}

function readPackageVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "package.json"), "utf8"));
    if (typeof pkg.version === "string" && pkg.version) return pkg.version;
  } catch {
    // Fallback below.
  }
  return "2.0.0";
}

const DEFAULT_APP_VERSION = readPackageVersion();

/**
 * Validates a raw JSON manifest draft string using the real `validateManifest` engine.
 * Returns `{ valid: boolean, errors: Array<{ pointer: string, message: string }> }`.
 */
function validatePluginDraft(manifestJson, { appVersion = DEFAULT_APP_VERSION } = {}) {
  if (typeof manifestJson !== "string" || !manifestJson.trim()) {
    return { valid: false, errors: [{ pointer: "/", message: "Manifest JSON must be a non-empty string." }] };
  }
  if (Buffer.byteLength(manifestJson, "utf8") > LIMITS.manifestBytes) {
    return { valid: false, errors: [{ pointer: "/", message: `${MANIFEST} is larger than ${LIMITS.manifestBytes / 1024} KB.` }] };
  }

  let parsed;
  try {
    parsed = JSON.parse(manifestJson.replace(/^\uFEFF/, ""));
  } catch (error) {
    return {
      valid: false,
      errors: [{ pointer: "/", message: `Invalid JSON: ${error instanceof Error ? error.message : String(error)}` }],
    };
  }

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "beichen-plugin-draft-"));
  try {
    fs.writeFileSync(path.join(tempDir, MANIFEST), manifestJson, "utf8");
    materializeDraftCompanions(tempDir, parsed);
    const checked = validateManifest(tempDir, { scope: "user", appVersion });
    const errors = checked.problems
      .filter((problem) => problem.severity === "error")
      .map((problem) => ({
        pointer: problem.pointer || "/",
        message: problem.message,
      }));
    return { valid: errors.length === 0, errors };
  } finally {
    try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch { /* noop */ }
  }
}

/**
 * Scaffolds a new plugin from a starter template (or customized manifestJson),
 * validates it with the real `validateManifest`, and installs it into the user plugins folder.
 */
function scaffoldPlugin(input, { userRoot, appVersion = DEFAULT_APP_VERSION, registry, context = {}, refresh } = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "Invalid scaffold request." };
  }
  const id = typeof input.id === "string" ? input.id.trim() : "";
  const name = typeof input.name === "string" ? input.name.trim() : "";
  const description = typeof input.description === "string" ? input.description.trim() : "";
  const kind = typeof input.kind === "string" ? input.kind.trim() : "";

  if (!PLUGIN_ID.test(id)) {
    return { ok: false, error: "Plugin id must match ^[a-z0-9][a-z0-9-]{1,63}$." };
  }
  if (id.startsWith(RESERVED_PREFIX)) {
    return { ok: false, error: `The "${RESERVED_PREFIX}" prefix is reserved for built-in plugins.` };
  }
  if (!VALID_KINDS.has(kind)) {
    return { ok: false, error: 'Plugin kind must be "theme", "command", "skill", or "mcp".' };
  }
  if (!name || name.length > 80) {
    return { ok: false, error: "Plugin name must be 1-80 characters." };
  }

  let manifest;
  if (typeof input.manifestJson === "string" && input.manifestJson.trim()) {
    try {
      manifest = JSON.parse(input.manifestJson.replace(/^\uFEFF/, ""));
    } catch (error) {
      return { ok: false, error: `Invalid manifest JSON: ${error instanceof Error ? error.message : String(error)}` };
    }
    if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
      return { ok: false, error: "Manifest must be a JSON object." };
    }
    manifest.id = id;
    if (!manifest.name) manifest.name = name;
    if (!manifest.description) manifest.description = description || name;
  } else {
    manifest = buildTemplateManifest(kind, {
      id,
      name,
      description: description || `${name} plugin for 北辰 Pi.`,
    });
  }

  const tempParent = fs.mkdtempSync(path.join(os.tmpdir(), "beichen-plugin-scaffold-"));
  const sourceDir = path.join(tempParent, id);
  try {
    fs.mkdirSync(sourceDir, { recursive: true });
    const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
    fs.writeFileSync(path.join(sourceDir, MANIFEST), manifestText, "utf8");

    const companions = buildCompanionFiles(kind, manifest);
    for (const [relPath, body] of Object.entries(companions)) {
      const target = path.resolve(sourceDir, ...relPath.split("/"));
      if (!within(sourceDir, target)) continue;
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, body, "utf8");
    }
    // Also materialize any additional custom paths referenced in edited manifestJson.
    materializeDraftCompanions(sourceDir, manifest);

    const checked = validateManifest(sourceDir, { scope: "user", appVersion });
    const errors = checked.problems.filter((p) => p.severity === "error");
    if (errors.length > 0) {
      return {
        ok: false,
        error: errors.map((e) => `${e.pointer || "/"} ${e.message}`).join("; "),
      };
    }

    if (registry && typeof registry.install === "function") {
      try {
        const installed = registry.install(sourceDir, context);
        if (installed && installed.downgrade) {
          return { ok: false, error: `Plugin "${id}" already exists with a newer version (${installed.downgrade.from}).` };
        }
        if (typeof refresh === "function") refresh();
        const folder = typeof registry.folderFor === "function" ? registry.folderFor(id, context) : path.join(userRoot || "", id);
        return { ok: true, id, folder };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    }

    if (typeof userRoot !== "string" || !path.isAbsolute(userRoot)) {
      return { ok: false, error: "Plugin userRoot is not configured." };
    }
    fs.mkdirSync(userRoot, { recursive: true });
    const realUserRoot = fs.realpathSync.native(userRoot);
    const dest = path.join(realUserRoot, id);
    if (!within(realUserRoot, dest) || dest === realUserRoot) {
      return { ok: false, error: "Unsafe plugin destination path." };
    }
    if (fs.existsSync(dest)) {
      return { ok: false, error: `plugin_target_occupied: ${id}` };
    }
    fs.cpSync(sourceDir, dest, { recursive: true, errorOnExist: true });
    if (typeof refresh === "function") refresh();
    return { ok: true, id, folder: dest };
  } finally {
    try { fs.rmSync(tempParent, { recursive: true, force: true }); } catch { /* noop */ }
  }
}

module.exports = {
  getPluginGallery,
  validatePluginDraft,
  scaffoldPlugin,
  buildTemplateManifest,
  buildCompanionFiles,
};
