"use strict";

const path = require("node:path");
const fs = require("node:fs/promises");
const { parsePatch } = require("../workspace/patch-format.cjs");
const { parseMultiEdit } = require("../workspace/multi-edit.cjs");
const { inspectWorkspacePath, isInside, pathKey, realDirectory } = require("../workspace/workspace-paths.cjs");
const { compileGlob } = require("../workspace/glob.cjs");

const MODES = new Set(["manual", "accept-edits", "plan", "auto", "bypass"]);
const POWERSHELL_TOOL = "beichen_powershell";
const OUTSIDE_FILE_TOOL = "beichen_outside_file";
const POLICY_COMMAND = "beichen-native-permission-policy";
const POLICY_REQUIRED = "Pi 受控权限扩展未验证。请重新启动北辰或检查安装，恢复后才能运行 Agent。";
const EDITS = new Set(["write", "edit", "apply_patch", "multi_edit"]);
const SCANS = new Set(["grep", "find", "ls"]);
const INTERNAL_ARTIFACT_TOOLS = new Set(["read_artifact", "publish_artifact"]);
const WEB_TOOLS = new Set(["web_search", "web_fetch"]);
const OPERATOR_TOOLS = new Set(["AskUserQuestion", "TodoWrite"]);
// delegate_task starts a read-only worker in its own checkout; that worker's
// own commands and decisions go through the Mission inbox.
// r3-missions: browser_check opens only a loopback origin the person approved
// for this session (the host asks), in an isolated browser; it writes nothing.
const DELEGATION_TOOLS = new Set(["delegate_task", "browser_check"]);
// The Plan loop's own tool: it only shows the plan to the person and waits for their decision.
const SUBMIT_PLAN_TOOL = "beichen_submit_plan";
const RAW_SHELL_BLOCK = "直接 Pi Shell 在受控模式下不可用。为会话创建 Git 工作树后，可通过 Agent 的受控 PowerShell 工具运行命令。";

// An unknown or missing mode fails closed to Manual: every action asks.
function normalizePermissionMode(mode) {
  return MODES.has(mode) ? mode : "manual";
}

function requirePermissionMode(mode) {
  if (!MODES.has(mode)) throw new Error("权限模式无效");
  return mode;
}

function hasNativePermissionPolicy(commands, extensionPath) {
  return Array.isArray(commands) && commands.some((entry) =>
    entry?.name === POLICY_COMMAND && entry.source === "extension" &&
    typeof entry.sourceInfo?.path === "string" && pathKey(path.resolve(entry.sourceInfo.path)) === pathKey(path.resolve(extensionPath)));
}

const SENSITIVE_NAMES = new Set([".npmrc", ".yarnrc", ".yarnrc.yml", ".pypirc", ".netrc", ".gitmodules",
  "agents.md", "agents.override.md", "claude.md", "claude.local.md", "gemini.md", "guardrails.md"]);
const SENSITIVE_DIRECTORIES = new Set([".claude", ".codex", ".gemini", ".agents", ".pi", ".beichen", ".husky", ".githooks", ".vscode",
  ".idea", ".devcontainer", ".cursor", ".windsurf"]);
// Files a tool reads or runs on its own: editor/agent wiring, Git filter drivers, direnv, MCP servers.
for (const name of [".gitattributes", ".envrc", ".mcp.json", ".pre-commit-config.yaml", ".cursorrules", ".windsurfrules"]) SENSITIVE_NAMES.add(name);
// Dependency lockfiles: a changed resolution or integrity hash can pull different code on the next install.
const LOCKFILES = new Set(["package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb", "cargo.lock",
  "poetry.lock", "pipfile.lock", "uv.lock", "composer.lock", "gemfile.lock", "go.sum", "packages.lock.json", "flake.lock"]);
// CI definitions outside .github/workflows.
const AUTOMATION_NAMES = new Set([".gitlab-ci.yml", "azure-pipelines.yml", "jenkinsfile", ".travis.yml", "bitbucket-pipelines.yml",
  "appveyor.yml", ".drone.yml"]);
const AUTOMATION_DIRECTORIES = new Set([".circleci", ".buildkite"]);
const PLAN_BLOCK = "Plan 模式只允许读取、检索、只读 PowerShell 巡检与提交计划；用 beichen_submit_plan 提交计划并获批准后才能修改文件或运行其他命令。 · " +
  "Plan mode is read-only: read, search, run verified read-only PowerShell inspection commands, and present the plan with beichen_submit_plan before editing files or running mutating commands.";
const MODE_BLOCK = "当前权限模式不允许此工具操作。 · The current permission mode does not allow this tool.";

const READ_ONLY_PS_MAX_LENGTH = 4_000;
const READ_ONLY_PS_FORBIDDEN_UNQUOTED = new Set([";", "|", "&", ">", "<", "(", ")", "{", "}", "$", "`", "@", "#"]);
const SAFE_ERROR_ACTIONS = new Set(["stop", "continue", "silentlycontinue", "ignore"]);
const READ_ONLY_PS_CMDLETS = Object.freeze({
  "get-childitem": new Set([
    "-path", "-literalpath", "-filter", "-include", "-exclude", "-recurse", "-depth",
    "-force", "-name", "-file", "-directory", "-hidden", "-readonly", "-attributes", "-erroraction", "-ea",
  ]),
  "get-content": new Set([
    "-path", "-literalpath", "-totalcount", "-head", "-first", "-tail", "-last",
    "-readcount", "-raw", "-encoding", "-filter", "-include", "-exclude", "-force", "-delimiter", "-erroraction", "-ea",
  ]),
  "select-string": new Set([
    "-pattern", "-path", "-literalpath", "-simplematch", "-casesensitive", "-notmatch",
    "-list", "-quiet", "-allmatches", "-context", "-encoding", "-include", "-exclude", "-raw", "-erroraction", "-ea",
  ]),
  "test-path": new Set([
    "-path", "-literalpath", "-pathtype", "-isvalid", "-include", "-exclude", "-filter",
    "-olderthan", "-newerthan", "-erroraction", "-ea",
  ]),
  "get-item": new Set([
    "-path", "-literalpath", "-filter", "-include", "-exclude", "-force", "-erroraction", "-ea",
  ]),
  "measure-object": new Set([
    "-line", "-word", "-character", "-ignorewhitespace", "-property", "-sum", "-average",
    "-maximum", "-minimum", "-allstats", "-inputobject", "-erroraction", "-ea",
  ]),
  "get-location": new Set(["-psdrive", "-psprovider", "-stack", "-stackname", "-erroraction", "-ea"]),
  "resolve-path": new Set(["-path", "-literalpath", "-relative", "-erroraction", "-ea"]),
});

function tokenizePowerShellReadOnly(command) {
  if (typeof command !== "string") return { ok: false, reason: "invalid_command" };
  const trimmed = command.trim();
  if (!trimmed || trimmed.length > READ_ONLY_PS_MAX_LENGTH) return { ok: false, reason: "invalid_length" };
  if (/[\x00-\x08\x0a-\x1f\x7f\u0085\u2028\u2029]/.test(trimmed)) return { ok: false, reason: "control_or_multiline" };
  const tokens = [];
  let index = 0;
  while (index < trimmed.length) {
    while (index < trimmed.length && (trimmed[index] === " " || trimmed[index] === "\t")) index++;
    if (index >= trimmed.length) break;
    const ch = trimmed[index];
    if (ch === "'") {
      index++;
      let value = "";
      let closed = false;
      while (index < trimmed.length) {
        if (trimmed[index] === "'") {
          if (trimmed[index + 1] === "'") { value += "'"; index += 2; continue; }
          index++;
          closed = true;
          break;
        }
        value += trimmed[index++];
      }
      if (!closed) return { ok: false, reason: "unclosed_single_quote" };
      if (index < trimmed.length && trimmed[index] !== " " && trimmed[index] !== "\t") return { ok: false, reason: "adjacent_token" };
      tokens.push({ value, quote: "single" });
      continue;
    }
    if (ch === '"') {
      index++;
      let value = "";
      let closed = false;
      while (index < trimmed.length) {
        const current = trimmed[index];
        if (current === "$" || current === "`") return { ok: false, reason: "double_quote_expansion" };
        if (current === '"') {
          if (trimmed[index + 1] === '"') { value += '"'; index += 2; continue; }
          index++;
          closed = true;
          break;
        }
        value += current;
        index++;
      }
      if (!closed) return { ok: false, reason: "unclosed_double_quote" };
      if (index < trimmed.length && trimmed[index] !== " " && trimmed[index] !== "\t") return { ok: false, reason: "adjacent_token" };
      tokens.push({ value, quote: "double" });
      continue;
    }
    let value = "";
    while (index < trimmed.length && trimmed[index] !== " " && trimmed[index] !== "\t") {
      const current = trimmed[index];
      if (READ_ONLY_PS_FORBIDDEN_UNQUOTED.has(current)) return { ok: false, reason: `forbidden_operator:${current}` };
      if (current === "'" || current === '"') return { ok: false, reason: "embedded_quote" };
      value += current;
      index++;
    }
    tokens.push({ value, quote: "none" });
  }
  if (!tokens.length) return { ok: false, reason: "empty" };
  return { ok: true, tokens };
}

function matchFlag(token, exactSet, patterns = []) {
  return exactSet.has(token) || patterns.some((pattern) => pattern.test(token));
}

function verifyGitReadOnly(args) {
  if (!args.length) return { ok: false, reason: "git_missing_subcommand" };
  let cursor = 0;
  if (args[cursor].quote === "none" && args[cursor].value === "--no-pager") cursor++;
  if (cursor >= args.length) return { ok: false, reason: "git_missing_subcommand" };
  const subToken = args[cursor++];
  if (subToken.quote !== "none") return { ok: false, reason: "git_quoted_subcommand" };
  const sub = subToken.value;
  const rest = args.slice(cursor);

  const checkFlags = (exact, patterns = [], { valueFlags = new Set(), allowPositional = () => true, onFlag = () => {} } = {}) => {
    let afterDoubleDash = false;
    let expectsValue = false;
    for (const token of rest) {
      if (expectsValue) {
        expectsValue = false;
        continue;
      }
      if (afterDoubleDash) continue;
      if (token.quote === "none" && token.value === "--") {
        afterDoubleDash = true;
        continue;
      }
      if (token.quote === "none" && token.value.startsWith("-")) {
        if (!matchFlag(token.value, exact, patterns)) return { ok: false, reason: `git_${sub}_flag_denied:${token.value}` };
        onFlag(token.value);
        if (valueFlags.has(token.value)) expectsValue = true;
        continue;
      }
      if (!allowPositional(token)) return { ok: false, reason: `git_${sub}_positional_denied` };
    }
    return expectsValue ? { ok: false, reason: `git_${sub}_missing_flag_value` } : { ok: true };
  };

  if (sub === "status") {
    return checkFlags(new Set([
      "-s", "--short", "-b", "--branch", "--porcelain", "--porcelain=v1", "--porcelain=v2",
      "--show-stash", "--long", "-v", "--verbose", "-u", "-uno", "-unormal", "-uall",
      "--untracked-files", "--untracked-files=no", "--untracked-files=normal", "--untracked-files=all",
      "--ignored", "--ignored=traditional", "--ignored=no", "--ignored=matching",
      "-z", "--renames", "--no-renames", "--ahead-behind", "--no-ahead-behind", "--column", "--no-column",
    ]));
  }
  if (sub === "diff") {
    return checkFlags(new Set([
      "--stat", "--numstat", "--shortstat", "--summary", "--name-only", "--name-status",
      "--cached", "--staged", "--no-ext-diff", "--no-textconv", "--color", "--no-color",
      "-U", "-w", "--ignore-all-space", "-b", "--ignore-space-change", "--ignore-blank-lines",
      "--ignore-space-at-eol", "--check", "--compact-summary", "--dirstat", "--raw",
      "-p", "--patch", "-s", "--no-patch", "--word-diff", "-M", "--find-renames", "-C", "--find-copies",
      "--relative", "-G", "-S", "--pickaxe-all", "--merge-base", "--ignore-submodules",
    ]), [
      /^-U\d+$/, /^--unified=\d+$/, /^--color=(never|always|auto)$/,
      /^--word-diff=(plain|porcelain|none|color)$/, /^--diff-filter=[ACDMRTUXB*]+$/i,
      /^--ignore-submodules=(none|untracked|dirty|all)$/,
    ], { valueFlags: new Set(["-U", "-G", "-S"]) });
  }
  if (sub === "log") {
    return checkFlags(new Set([
      "-n", "--max-count", "--oneline", "--stat", "--numstat", "--shortstat", "--name-only", "--name-status",
      "--graph", "--decorate", "--no-decorate", "--all", "--branches", "--tags", "--remotes",
      "--first-parent", "--merges", "--no-merges", "--reverse", "--abbrev-commit", "--no-abbrev-commit",
      "--format", "--pretty", "--since", "--after", "--until", "--before", "--author", "--grep",
      "-S", "-G", "-p", "--patch", "--no-patch", "-s", "--follow", "--color", "--no-color",
      "--date", "--topo-order", "--date-order", "--no-ext-diff", "--no-textconv",
    ]), [
      /^-n\d+$/, /^-\d+$/, /^--max-count=\d+$/, /^--decorate=(short|full|no|auto)$/,
      /^--color=(never|always|auto)$/, /^--date=(relative|local|iso|iso-strict|rfc|short|raw|human|unix|default)$/,
      /^--(?:format|pretty|since|after|until|before|author|grep)=[^\0\r\n]+$/,
    ], { valueFlags: new Set(["-n", "--max-count", "--format", "--pretty", "--since", "--after", "--until", "--before", "--author", "--grep", "-S", "-G", "--date"]) });
  }
  if (sub === "show") {
    return checkFlags(new Set([
      "--stat", "--numstat", "--shortstat", "--name-only", "--name-status", "--oneline",
      "--format", "--pretty", "--no-patch", "-s", "-p", "--patch", "-U",
      "--color", "--no-color", "--date", "--abbrev-commit", "--no-ext-diff", "--no-textconv",
    ]), [
      /^-U\d+$/, /^--unified=\d+$/, /^--color=(never|always|auto)$/,
      /^--date=(relative|local|iso|iso-strict|rfc|short|raw|human|unix|default)$/,
      /^--(?:format|pretty)=[^\0\r\n]+$/,
    ], { valueFlags: new Set(["--format", "--pretty", "-U", "--date"]) });
  }
  if (sub === "rev-parse") {
    return checkFlags(new Set([
      "--abbrev-ref", "--short", "--verify", "--quiet", "-q",
      "--show-toplevel", "--show-prefix", "--show-cdup", "--is-inside-work-tree", "--is-bare-repository",
      "--symbolic", "--symbolic-full-name", "--git-common-dir", "--git-dir",
    ]), [/^--short=\d+$/]);
  }
  if (sub === "branch") {
    let hasListFlag = false;
    return checkFlags(new Set([
      "--list", "-l", "-a", "--all", "-r", "--remotes", "-v", "-vv", "--verbose", "--show-current",
      "--no-color", "--color", "--format", "--sort", "--contains", "--no-contains", "--merged", "--no-merged",
      "--points-at", "--abbrev", "--no-abbrev", "--column", "--no-column", "-i", "--ignore-case",
    ]), [
      /^--color=(never|always|auto)$/, /^--format=[^\0\r\n]+$/, /^--sort=[A-Za-z0-9:._-]+$/,
      /^--(?:contains|no-contains|merged|no-merged|points-at)=[^\0\r\n]+$/, /^--abbrev=\d+$/,
    ], {
      valueFlags: new Set(["--format", "--sort", "--contains", "--no-contains", "--merged", "--no-merged", "--points-at"]),
      onFlag: (flag) => { if (flag === "--list" || flag === "-l") hasListFlag = true; },
      // Positional arguments without --list create a branch; refuse them.
      allowPositional: () => hasListFlag,
    });
  }
  return { ok: false, reason: `git_subcommand_denied:${sub}` };
}

function verifyRgReadOnly(args) {
  const exact = new Set([
    "-n", "--line-number", "-N", "--no-line-number", "-i", "--ignore-case", "-s", "--case-sensitive",
    "-S", "--smart-case", "-F", "--fixed-strings", "-w", "--word-regexp", "-x", "--line-regexp",
    "-v", "--invert-match", "-c", "--count", "--count-matches", "-l", "--files-with-matches",
    "--files-without-match", "--files", "-o", "--only-matching", "-H", "--with-filename", "-I", "--no-filename",
    "--heading", "--no-heading", "--hidden", "--no-ignore", "-u", "-uu",
    "-A", "--after-context", "-B", "--before-context", "-C", "--context",
    "-m", "--max-count", "-d", "--max-depth", "--max-filesize",
    "-g", "--glob", "--iglob", "-t", "--type", "-T", "--type-not", "--type-list",
    "-e", "--regexp", "-U", "--multiline", "--multiline-dotall",
    "--stats", "--json", "--vimgrep", "--column", "--color", "--sort", "--sortr", "--follow", "-L", "--pcre2",
  ]);
  const valueFlags = new Set([
    "-A", "--after-context", "-B", "--before-context", "-C", "--context",
    "-m", "--max-count", "-d", "--max-depth", "--max-filesize",
    "-g", "--glob", "--iglob", "-t", "--type", "-T", "--type-not", "-e", "--regexp", "--color", "--sort", "--sortr",
  ]);
  const patterns = [
    /^-[nNisSFwxvcloHIuUL]+$/,
    /^--(?:after-context|before-context|context|max-count|max-depth)=\d+$/,
    /^--max-filesize=[0-9]+[KMG]?$/i,
    /^--(?:glob|iglob|type|type-not|regexp)=[^\0\r\n]+$/,
    /^--color=(never|always|auto|ansi)$/,
    /^--sortr?=(path|modified|accessed|created|none)$/,
  ];
  let afterDoubleDash = false;
  let expectsValue = false;
  for (const token of args) {
    if (expectsValue) { expectsValue = false; continue; }
    if (afterDoubleDash) continue;
    if (token.quote === "none" && token.value === "--") { afterDoubleDash = true; continue; }
    if (token.quote === "none" && token.value.startsWith("-")) {
      if (!matchFlag(token.value, exact, patterns)) return { ok: false, reason: `rg_flag_denied:${token.value}` };
      if (valueFlags.has(token.value)) expectsValue = true;
    }
  }
  return expectsValue ? { ok: false, reason: "rg_missing_flag_value" } : { ok: true };
}

function verifyFdReadOnly(args) {
  const exact = new Set([
    "-H", "--hidden", "-I", "--no-ignore", "--no-ignore-vcs", "-u", "--unrestricted",
    "-s", "--case-sensitive", "-i", "--ignore-case", "-g", "--glob", "--regex", "-F", "--fixed-strings",
    "-a", "--absolute-path", "-l", "--list-details", "-L", "--follow", "-p", "--full-path", "-0", "--print0",
    "-d", "--max-depth", "--min-depth", "--exact-depth",
    "-t", "--type", "-e", "--extension", "-E", "--exclude", "-S", "--size",
    "--changed-within", "--changed-before", "--max-results", "-1", "-q", "--quiet",
    "--color", "--strip-cwd-prefix", "--base-directory", "--search-path",
  ]);
  const valueFlags = new Set([
    "-d", "--max-depth", "--min-depth", "--exact-depth",
    "-t", "--type", "-e", "--extension", "-E", "--exclude", "-S", "--size",
    "--changed-within", "--changed-before", "--max-results", "--color", "--base-directory", "--search-path",
  ]);
  const patterns = [
    /^-[HIusigFalLp01q]+$/,
    /^--(?:max-depth|min-depth|exact-depth|max-results)=\d+$/,
    /^--(?:type|extension|exclude|size|changed-within|changed-before|base-directory|search-path)=[^\0\r\n]+$/,
    /^--color=(never|always|auto)$/,
  ];
  let afterDoubleDash = false;
  let expectsValue = false;
  for (const token of args) {
    if (expectsValue) { expectsValue = false; continue; }
    if (afterDoubleDash) continue;
    if (token.quote === "none" && token.value === "--") { afterDoubleDash = true; continue; }
    if (token.quote === "none" && token.value.startsWith("-")) {
      if (!matchFlag(token.value, exact, patterns)) return { ok: false, reason: `fd_flag_denied:${token.value}` };
      if (valueFlags.has(token.value)) expectsValue = true;
    }
  }
  return expectsValue ? { ok: false, reason: "fd_missing_flag_value" } : { ok: true };
}

/**
 * Strictly verifies that a PowerShell command string is a single, non-chained,
 * non-redirected, non-subexpression read-only inspection command. Fails closed
 * on any unknown cmdlet, flag, shell metacharacter, or ambiguous syntax.
 */
function verifyReadOnlyPowerShell(command) {
  const lexed = tokenizePowerShellReadOnly(command);
  if (!lexed.ok) return lexed;
  const [head, ...rest] = lexed.tokens;
  if (head.quote !== "none") return { ok: false, reason: "quoted_command" };
  if (/[\\/:*?.\s]/.test(head.value)) return { ok: false, reason: "qualified_command" };
  const name = head.value.toLowerCase();
  if (name === "git") {
    const verdict = verifyGitReadOnly(rest);
    return verdict.ok ? { ok: true, command: "git", tokens: lexed.tokens.map((t) => t.value) } : verdict;
  }
  if (name === "rg") {
    const verdict = verifyRgReadOnly(rest);
    return verdict.ok ? { ok: true, command: "rg", tokens: lexed.tokens.map((t) => t.value) } : verdict;
  }
  if (name === "fd") {
    const verdict = verifyFdReadOnly(rest);
    return verdict.ok ? { ok: true, command: "fd", tokens: lexed.tokens.map((t) => t.value) } : verdict;
  }
  const allowedParams = READ_ONLY_PS_CMDLETS[name];
  if (!allowedParams) return { ok: false, reason: `cmdlet_denied:${name}` };
  let checkErrorAction = false;
  for (const token of rest) {
    if (checkErrorAction) {
      checkErrorAction = false;
      if (!SAFE_ERROR_ACTIONS.has(token.value.toLowerCase())) return { ok: false, reason: "unsafe_error_action" };
      continue;
    }
    if (token.quote === "none" && token.value.startsWith("-")) {
      const colon = token.value.indexOf(":");
      const param = (colon >= 0 ? token.value.slice(0, colon) : token.value).toLowerCase();
      if (!allowedParams.has(param)) return { ok: false, reason: `param_denied:${param}` };
      if (param === "-erroraction" || param === "-ea") {
        if (colon >= 0) {
          if (!SAFE_ERROR_ACTIONS.has(token.value.slice(colon + 1).toLowerCase())) return { ok: false, reason: "unsafe_error_action" };
        } else {
          checkErrorAction = true;
        }
      }
    }
  }
  if (checkErrorAction) return { ok: false, reason: "missing_error_action" };
  return { ok: true, command: name, tokens: lexed.tokens.map((t) => t.value) };
}

function isVerifiedReadOnlyPowerShell(command) {
  return verifyReadOnlyPowerShell(command).ok;
}

// Files that steer the agent itself, hold credentials or run automatically.
// Edits to them keep asking in Accept Edits and Auto.
function sensitiveEditReason(value) {
  if (typeof value !== "string" || !value) return undefined;
  const segments = value.replaceAll("\\", "/").split("/").filter(Boolean).map((segment) => segment.toLowerCase());
  const name = segments.at(-1) ?? "";
  if (/^\.env(?:\..+)?$/.test(name) && !/^\.env\.(?:example|sample|template)$/.test(name)) return "secrets";
  if (SENSITIVE_NAMES.has(name)) return name.endsWith(".md") ? "instructions" : "configuration";
  if (LOCKFILES.has(name)) return "dependencies";
  if (AUTOMATION_NAMES.has(name)) return "automation";
  if (segments.slice(0, -1).some((segment) => AUTOMATION_DIRECTORIES.has(segment))) return "automation";
  const workflows = segments.findIndex((segment, index) => segment === ".github" && segments[index + 1] === "workflows");
  if (workflows >= 0 && workflows < segments.length - 2) return "automation";
  if (segments.slice(0, -1).some((segment) => SENSITIVE_DIRECTORIES.has(segment))) return "configuration";
  return undefined;
}

/** The protected paths behind sensitiveEditReason, by reason, for the effective-rules view. */
function protectedPathCatalog() {
  const names = [...SENSITIVE_NAMES];
  return [
    { reason: "secrets", names: [".env", ".env.*"], except: [".env.example", ".env.sample", ".env.template"] },
    { reason: "instructions", names: names.filter((name) => name.endsWith(".md")).sort() },
    { reason: "configuration", names: names.filter((name) => !name.endsWith(".md")).sort(),
      directories: [...SENSITIVE_DIRECTORIES].sort().map((name) => `${name}/`) },
    { reason: "dependencies", names: [...LOCKFILES].sort() },
    { reason: "automation", names: [...AUTOMATION_NAMES].sort(), directories: [".github/workflows/", ...[...AUTOMATION_DIRECTORIES].sort().map((name) => `${name}/`)] },
  ];
}

function editTargets(tool, input) {
  if (!input || typeof input !== "object") return [];
  if (tool === "write" || tool === "edit") return [input.path ?? input.file_path].filter((value) => typeof value === "string");
  if (tool === "multi_edit") {
    return Array.isArray(input.files) ? input.files.map((file) => file?.path).filter((value) => typeof value === "string") : [];
  }
  if (tool === "apply_patch") {
    try {
      return parsePatch(input.patch).flatMap(({ file, destination }) => destination ? [file, destination] : [file]);
    } catch {
      return [];
    }
  }
  return [];
}

// Absolute targets are classified by their path inside the session directory,
// so a project that itself lives below, say, a .vscode folder is not flagged.
function workspaceRelative(value, cwd) {
  if (typeof cwd !== "string" || !cwd || !(path.isAbsolute(value) || path.win32.isAbsolute(value))) return value;
  const relative = path.relative(path.resolve(cwd), path.resolve(value));
  return relative && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative) ? relative : value;
}

function sensitiveEdits(tool, input, cwd) {
  return editTargets(tool, input).map((target) => ({ path: target, reason: sensitiveEditReason(workspaceRelative(target, cwd)) }))
    .filter(({ reason }) => reason);
}

function permissionFor(mode, tool, input, cwd) {
  // These tools interact with the current operator and app-owned session state.
  if (OPERATOR_TOOLS.has(tool) || DELEGATION_TOOLS.has(tool) || tool === SUBMIT_PLAN_TOOL) return "allow";
  const selected = normalizePermissionMode(mode);
  // The trusted broker shows its own exact file approval card for every
  // request without a saved grant. Plan mode keeps the read action only.
  if (tool === OUTSIDE_FILE_TOOL) return selected === "plan" && input !== undefined && input?.action !== "read" ? "deny" : "allow";
  const shell = tool === POWERSHELL_TOOL;
  const writable = EDITS.has(tool);
  const mcp = tool === "mcp_call" || tool === "mcp_list";
  const connectsMcp = tool === "mcp_call" || (tool === "mcp_list" && input?.serverId !== undefined);
  const web = WEB_TOOLS.has(tool);
  if (!shell && !writable && !SCANS.has(tool) && tool !== "read" && tool !== "read_document" && tool !== "beichen_recall_tool_result" &&
    !mcp && !web && !INTERNAL_ARTIFACT_TOOLS.has(tool)) return "deny";
  if (selected === "plan") {
    if (writable || connectsMcp || web) return "deny";
    if (shell) return input === undefined || isVerifiedReadOnlyPowerShell(input?.command) ? "allow" : "deny";
  }
  if (selected === "manual" || (selected === "accept-edits" && (shell || connectsMcp || web))) return "confirm";
  if (writable && (selected === "accept-edits" || selected === "auto") && sensitiveEdits(tool, input, cwd).length) return "confirm";
  // The kernel is the boundary. This classifier only decides whether the
  // user should review an isolated action with a broader possible effect.
  if (selected === "auto" && shell && !isVerifiedReadOnlyPowerShell(input?.command)) {
    return "confirm";
  }
  return "allow";
}

function relativeToWorkspace(root, value) {
  if (typeof value !== "string" || !value || value.includes("\0")) throw new Error("工具路径无效");
  const target = path.resolve(root, value);
  if (pathKey(root) === pathKey(target)) return ".";
  if (!isInside(root, target)) throw new Error("工具路径超出当前工作区");
  // Reject traversal syntax, streams, and reserved components before the
  // normalized absolute path is handed to the underlying Pi tool.
  if (value.replaceAll("\\", "/").split("/").includes("..")) throw new Error("工具路径包含父目录跳转");
  return path.relative(root, target);
}

async function guardedPath(root, value, tool) {
  const relative = relativeToWorkspace(root, value);
  if (relative === ".") {
    if (SCANS.has(tool)) return root;
    throw new Error("文件工具需要指定工作区内的文件");
  }
  const target = await inspectWorkspacePath(root, relative, tool === "find" || tool === "ls" ? "directory" :
    tool === "grep" ? "any" : "file");
  if (tool !== "write" && !target.info) throw new Error("工具路径不存在");
  if (target.info?.isFile() && target.info.nlink > 1) throw new Error("工具不能访问多重硬链接文件");
  return target.absolute;
}

// Re-checks a path that passed the tool_call guard immediately before the tool
// touches it, so a link created in between is not followed.
async function revalidateToolPath(cwd, absolute, { kind = "file", allowMissing = false } = {}) {
  const root = await realDirectory(cwd);
  if (typeof absolute !== "string" || !path.isAbsolute(absolute)) throw new Error("工具路径无效 · Invalid tool path");
  const target = path.resolve(absolute);
  if (pathKey(target) === pathKey(root)) {
    if (kind === "directory" || kind === "any") return { root, relative: ".", absolute: root };
    throw new Error("文件工具需要指定工作区内的文件 · A file inside the workspace is required");
  }
  if (!isInside(root, target)) throw new Error("工具路径超出当前工作区 · The tool path is outside the current workspace");
  const relative = path.relative(root, target).replaceAll("\\", "/");
  const checked = await inspectWorkspacePath(root, relative, kind);
  if (!checked.info && !allowMissing) throw new Error("工具路径不存在 · The tool path does not exist");
  if (checked.info?.isFile() && checked.info.nlink > 1) throw new Error("工具不能访问多重硬链接文件 · The tool cannot access a multiply linked file");
  return { root, relative, absolute: checked.absolute, info: checked.info };
}

// Finds regular files by glob below `cwd`. With the pinned ripgrep (`rg`) the
// enumeration respects .gitignore like grep and Pi's fd-based find; without it
// a sorted breadth-first walk is used. Either way every match is re-checked at
// the workspace boundary and shared hard links are left out.
async function findInWorkspace(pattern, cwd, options, signal, rg) {
  if (typeof pattern !== "string" || !pattern || path.isAbsolute(pattern) || path.win32.isAbsolute(pattern)) {
    throw new Error("需要工作区内的 Glob 模式 · A workspace-relative glob is required");
  }
  const root = await realDirectory(cwd);
  // Windows paths are case-insensitive, so the glob is too. Hidden files match
  // like they do for grep and Pi's own fd-based find.
  const portable = pattern.replaceAll("\\", "/");
  const match = compileGlob(portable);
  const byPath = portable.includes("/");
  const limit = Math.max(1, Math.min(1000, Math.trunc(options.limit) || 1000));
  const matches = (relative) => match.test(byPath ? relative : path.posix.basename(relative));
  if (rg) {
    const { listWorkspaceFiles } = require("../workspace/workspace-search.cjs");
    const found = await listWorkspaceFiles({ directory: root, rg, limit, signal, accept: async (relative) => {
      if (!matches(relative)) return false;
      try {
        const checked = await inspectWorkspacePath(root, relative, "file");
        return Boolean(checked.info?.isFile() && checked.info.nlink === 1);
      } catch {
        return false;
      }
    } });
    return found.sort();
  }
  const found = [];
  // Breadth-first over sorted names: the same tree always yields the same
  // results, including which entries a limit keeps.
  const pending = [{ parent: root, relative: "" }];
  while (pending.length && found.length < limit) {
    signal?.throwIfAborted();
    const directory = pending.shift();
    if (directory.relative) {
      const info = await inspectWorkspacePath(root, directory.relative, "directory");
      if (!info.info) continue;
    }
    const entries = (await fs.readdir(directory.parent, { withFileTypes: true }))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (entry.isSymbolicLink() || [".git", "node_modules"].includes(entry.name.toLowerCase())) continue;
      const relative = directory.relative ? `${directory.relative}/${entry.name}` : entry.name;
      const absolute = path.join(directory.parent, entry.name);
      const info = await fs.lstat(absolute).catch((error) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      });
      if (!info || info.isSymbolicLink()) continue;
      if (info.isDirectory()) pending.push({ parent: absolute, relative });
      if (info.isFile() && info.nlink === 1 && matches(relative)) {
        found.push(relative);
        if (found.length >= limit) break;
      }
    }
  }
  return found.sort();
}

async function prepareTool(tool, input, cwd) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("工具参数无效");
  if (tool === POWERSHELL_TOOL) {
    if (typeof input.command !== "string" || !input.command.trim() || input.command.includes("\0")) {
      throw new Error("PowerShell 命令无效");
    }
    return input.command;
  }
  if (tool === OUTSIDE_FILE_TOOL) {
    if ((input.action !== "read" && input.action !== "update") || typeof input.path !== "string" || !input.path || input.path.includes("\0")) {
      throw new Error("工作树外文件请求无效");
    }
    return (input.action === "read" ? "读取 " : "更新 ") + input.path;
  }
  if (tool === "beichen_recall_tool_result") return tool;
  if (INTERNAL_ARTIFACT_TOOLS.has(tool) || OPERATOR_TOOLS.has(tool) || DELEGATION_TOOLS.has(tool) || tool === SUBMIT_PLAN_TOOL) return tool;
  if (WEB_TOOLS.has(tool)) {
    const { fetchInput, searchInput } = require("../web-tools/policy.cjs");
    if (tool === "web_search") return searchInput(input).query;
    const { url } = fetchInput(input);
    return url.origin + url.pathname;
  }
  if (tool === "mcp_list" || tool === "mcp_call") {
    if (tool === "mcp_list" && input.serverId === undefined) return "读取已启用的 MCP 服务目录";
    if (typeof input.serverId !== "string" || !/^[a-f0-9]{64}$/.test(input.serverId)) throw new Error("MCP 服务标识无效");
    if (tool === "mcp_list") return `读取 MCP 工具定义\n${input.serverId}`;
    if (typeof input.name !== "string" || !/^[A-Za-z0-9_.:-]{1,128}$/.test(input.name)) throw new Error("MCP 工具名称无效");
    return `MCP 工具 ${input.name}\n${input.serverId}`;
  }
  const root = await realDirectory(cwd);
  if (tool === "multi_edit") {
    const groups = parseMultiEdit(input);
    for (const file of groups) {
      const target = await inspectWorkspacePath(root, file.path);
      if (!target.info || target.info.nlink !== 1) throw new Error("多处编辑需要工作区内已有的单链接文件");
    }
    return groups.map(({ path }) => path).join(", ");
  }
  if (tool === "apply_patch") {
    const operations = parsePatch(input.patch);
    for (const operation of operations) {
      for (const file of [operation.file, operation.destination]) {
        if (file) {
          const target = await inspectWorkspacePath(root, file);
          if (target.info?.nlink > 1) throw new Error("补丁工具不能修改多重硬链接文件");
        }
      }
    }
    return operations.map(({ file, destination }) => destination ? `${file} → ${destination}` : file).join(", ");
  }
  const key = Object.hasOwn(input, "file_path") && !Object.hasOwn(input, "path") ? "file_path" : "path";
  const requested = input[key] ?? (SCANS.has(tool) ? "." : undefined);
  const target = await guardedPath(root, requested, tool);
  input[key] = target;
  return path.relative(root, target).replaceAll("\\", "/") || ".";
}

module.exports = {
  normalizePermissionMode, requirePermissionMode, hasNativePermissionPolicy, permissionFor, prepareTool, findInWorkspace,
  revalidateToolPath, sensitiveEditReason, sensitiveEdits, protectedPathCatalog, editTargets,
  verifyReadOnlyPowerShell, isVerifiedReadOnlyPowerShell,
  POWERSHELL_TOOL, OUTSIDE_FILE_TOOL, SUBMIT_PLAN_TOOL, POLICY_COMMAND, POLICY_REQUIRED, RAW_SHELL_BLOCK, PLAN_BLOCK, MODE_BLOCK,
};
