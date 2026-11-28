"use strict";

const path = require("node:path");
const fs = require("node:fs/promises");
const { parsePatch } = require("../workspace/patch-format.cjs");
const { parseMultiEdit } = require("../workspace/multi-edit.cjs");
const { inspectWorkspacePath, isInside, pathKey, realDirectory } = require("../workspace/workspace-paths.cjs");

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
const RAW_SHELL_BLOCK = "直接 Pi Shell 在受控模式下不可用。为会话创建 Git 工作树后，可通过 Agent 的受控 PowerShell 工具运行命令。";

function normalizePermissionMode(mode) {
  return MODES.has(mode) ? mode : "auto";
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

function permissionFor(mode, tool, input) {
  // These tools interact with the current operator and app-owned session state.
  if (OPERATOR_TOOLS.has(tool)) return "allow";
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
  if (selected === "plan" && (shell || writable || connectsMcp || web)) return "deny";
  if (selected === "manual" || (selected === "accept-edits" && (shell || connectsMcp || web))) return "confirm";
  // The kernel is the boundary. This classifier only decides whether the
  // user should review an isolated action with a broader possible effect.
  const command = typeof input?.command === "string" ? input.command.trim() : "";
  if (selected === "auto" && shell &&
    !/^(?:Get-Location|Get-ChildItem|Get-Item|Get-Content|Resolve-Path)(?: [^;&|<>$`\r\n{}()]*)?$/i.test(command)) {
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

async function findInWorkspace(pattern, cwd, options, signal) {
  if (typeof pattern !== "string" || !pattern || path.isAbsolute(pattern) || path.win32.isAbsolute(pattern)) {
    throw new Error("需要工作区内的 Glob 模式");
  }
  const root = await realDirectory(cwd);
  const match = pattern.replaceAll("\\", "/");
  const byPath = match.includes("/");
  const limit = Math.max(1, Math.min(1000, Math.trunc(options.limit) || 1000));
  const found = [];
  const pending = [{ parent: root, relative: "" }];
  while (pending.length && found.length < limit) {
    signal?.throwIfAborted();
    const directory = pending.pop();
    if (directory.relative) {
      const info = await inspectWorkspacePath(root, directory.relative, "directory");
      if (!info.info) continue;
    }
    const entries = await fs.readdir(directory.parent, { withFileTypes: true });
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
      if (info.isFile() && info.nlink === 1 && path.posix.matchesGlob(byPath ? relative : entry.name, match)) {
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
  if (INTERNAL_ARTIFACT_TOOLS.has(tool) || OPERATOR_TOOLS.has(tool)) return tool;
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
  return path.relative(root, target) || ".";
}

module.exports = {
  normalizePermissionMode, requirePermissionMode, hasNativePermissionPolicy, permissionFor, prepareTool, findInWorkspace,
  POWERSHELL_TOOL, OUTSIDE_FILE_TOOL, POLICY_COMMAND, POLICY_REQUIRED, RAW_SHELL_BLOCK,
};
