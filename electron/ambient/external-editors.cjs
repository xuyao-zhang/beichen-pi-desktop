"use strict";

// Safe external editor detection and `file:line:column` launcher.
//
// SECURITY INVARIANTS:
// - Launches ONLY via `child_process.execFile` with `shell: false` (NEVER `shell: true`, NEVER `exec`).
// - Always resolves native executables (`.exe` on Windows) rather than `.cmd`/`.bat` shims.
// - Strictly validates & canonicalizes target paths, rejects control chars, device/UNC paths, and traversal.
// - When a workspace root is provided, enforces path containment inside that workspace.
// - Validates numeric `line` and `column` strictly as positive safe integers.

const childProcess = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const MAX_PATH_LENGTH = 4096;
const MAX_LINE = 10_000_000;
const MAX_COLUMN = 100_000;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const WINDOWS_DEVICE_OR_UNC = /^(?:\\\\|\/\/)/;

const EDITOR_SPECS = Object.freeze([
  {
    id: "vscode",
    name: "VS Code",
    supportsLineColumn: true,
    exeNames: ["Code.exe", "code"],
    shimNames: ["code.cmd"],
    winCandidates(env) {
      const list = [];
      if (env.LOCALAPPDATA) list.push(path.join(env.LOCALAPPDATA, "Programs", "Microsoft VS Code", "Code.exe"));
      if (env.ProgramFiles) list.push(path.join(env.ProgramFiles, "Microsoft VS Code", "Code.exe"));
      if (env["ProgramFiles(x86)"]) list.push(path.join(env["ProgramFiles(x86)"], "Microsoft VS Code", "Code.exe"));
      return list;
    },
    shimToExe(shimPath) {
      // Standard VS Code layout: <install>/bin/code.cmd -> <install>/Code.exe
      return path.resolve(path.dirname(shimPath), "..", "Code.exe");
    },
  },
  {
    id: "cursor",
    name: "Cursor",
    supportsLineColumn: true,
    exeNames: ["Cursor.exe", "cursor"],
    shimNames: ["cursor.cmd"],
    winCandidates(env) {
      const list = [];
      if (env.LOCALAPPDATA) list.push(path.join(env.LOCALAPPDATA, "Programs", "cursor", "Cursor.exe"));
      if (env.LOCALAPPDATA) list.push(path.join(env.LOCALAPPDATA, "Programs", "Cursor", "Cursor.exe"));
      if (env.ProgramFiles) list.push(path.join(env.ProgramFiles, "cursor", "Cursor.exe"));
      if (env.ProgramFiles) list.push(path.join(env.ProgramFiles, "Cursor", "Cursor.exe"));
      return list;
    },
    shimToExe(shimPath) {
      // Cursor layout: <install>/resources/app/bin/cursor.cmd -> <install>/Cursor.exe
      return path.resolve(path.dirname(shimPath), "..", "..", "..", "Cursor.exe");
    },
  },
  {
    id: "zed",
    name: "Zed",
    supportsLineColumn: true,
    exeNames: ["Zed.exe", "zed.exe", "zed"],
    shimNames: [],
    winCandidates(env) {
      const list = [];
      if (env.LOCALAPPDATA) list.push(path.join(env.LOCALAPPDATA, "Programs", "Zed", "Zed.exe"));
      if (env.LOCALAPPDATA) list.push(path.join(env.LOCALAPPDATA, "Zed", "Zed.exe"));
      if (env.ProgramFiles) list.push(path.join(env.ProgramFiles, "Zed", "Zed.exe"));
      return list;
    },
  },
  {
    id: "explorer",
    name: "Windows Explorer",
    supportsLineColumn: false,
    exeNames: ["explorer.exe"],
    shimNames: [],
    winCandidates(env) {
      const root = env.SystemRoot || env.WINDIR || "C:\\Windows";
      return [path.join(root, "explorer.exe")];
    },
  },
]);

function isFileSafe(filePath, fsImpl) {
  try {
    const stat = fsImpl.statSync(filePath);
    return stat.isFile();
  } catch {
    return false;
  }
}

function searchPathEntries(names, env, platform, fsImpl) {
  const rawPath = env.PATH || env.Path || "";
  if (!rawPath) return undefined;
  const sep = platform === "win32" ? ";" : ":";
  const dirs = rawPath.split(sep).map((d) => d.trim()).filter(Boolean);
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      if (isFileSafe(candidate, fsImpl)) return candidate;
    }
  }
  return undefined;
}

/**
 * Resolves a single editor spec to an executable path, or undefined if not installed.
 * On Windows, prefers native `.exe` binaries so we NEVER invoke `.cmd` through a shell.
 */
function resolveEditorExecutable(spec, { env = process.env, platform = process.platform, fsImpl = fs } = {}) {
  if (platform === "win32") {
    for (const candidate of spec.winCandidates(env)) {
      if (isFileSafe(candidate, fsImpl)) return candidate;
    }
    const directExe = searchPathEntries(spec.exeNames.filter((n) => /\.exe$/i.test(n)), env, platform, fsImpl);
    if (directExe) return directExe;
    if (spec.shimNames.length && typeof spec.shimToExe === "function") {
      const shim = searchPathEntries(spec.shimNames, env, platform, fsImpl);
      if (shim) {
        const mapped = spec.shimToExe(shim);
        if (isFileSafe(mapped, fsImpl)) return mapped;
      }
    }
    return undefined;
  }
  // Non-Windows fallback (macOS / Linux dev or unit tests)
  if (spec.id === "explorer") return undefined;
  return searchPathEntries(spec.exeNames.filter((n) => !/\.exe$/i.test(n)), env, platform, fsImpl);
}

/**
 * Auto-detects supported external editors on the host system.
 *
 * @returns {Array<{ id: string, name: string, available: boolean, executable?: string, supportsLineColumn: boolean }>}
 */
function detectExternalEditors(options = {}) {
  return EDITOR_SPECS.map((spec) => {
    const executable = resolveEditorExecutable(spec, options);
    return {
      id: spec.id,
      name: spec.name,
      available: Boolean(executable),
      ...(executable ? { executable } : {}),
      supportsLineColumn: spec.supportsLineColumn,
    };
  });
}

function isWithinRoot(root, target, platform = process.platform) {
  const rel = path.relative(root, target);
  if (platform === "win32") {
    // Check case-insensitive drive/root consistency as well
    if (rel === "") return true;
    return !rel.startsWith("..") && !path.isAbsolute(rel);
  }
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function realpathSafe(targetPath, fsImpl) {
  try {
    return typeof fsImpl.realpathSync?.native === "function"
      ? fsImpl.realpathSync.native(targetPath)
      : fsImpl.realpathSync(targetPath);
  } catch {
    return undefined;
  }
}

/**
 * Validates and canonicalizes a target path and optional line/column numbers.
 */
function validateOpenTarget({ targetPath, line, column, workspaceRoot, platform = process.platform, fsImpl = fs }) {
  if (typeof targetPath !== "string" || !targetPath.trim() || targetPath.length > MAX_PATH_LENGTH) {
    return { ok: false, error: "invalid_path" };
  }
  if (CONTROL_CHARS.test(targetPath)) {
    return { ok: false, error: "invalid_path_chars" };
  }
  if (platform === "win32" && WINDOWS_DEVICE_OR_UNC.test(targetPath)) {
    return { ok: false, error: "disallowed_path_namespace" };
  }
  // Reject explicit traversal segments in raw input before canonicalizing.
  const rawSegments = targetPath.split(/[\\/]+/);
  if (rawSegments.includes("..")) {
    return { ok: false, error: "path_traversal_rejected" };
  }

  let candidate;
  if (path.isAbsolute(targetPath)) {
    candidate = path.resolve(targetPath);
  } else if (typeof workspaceRoot === "string" && path.isAbsolute(workspaceRoot)) {
    candidate = path.resolve(workspaceRoot, targetPath);
  } else {
    return { ok: false, error: "relative_path_without_workspace" };
  }

  const realTarget = realpathSafe(candidate, fsImpl);
  if (!realTarget) {
    return { ok: false, error: "path_not_found" };
  }
  if (platform === "win32" && WINDOWS_DEVICE_OR_UNC.test(realTarget)) {
    return { ok: false, error: "disallowed_path_namespace" };
  }

  let stat;
  try {
    stat = fsImpl.statSync(realTarget);
  } catch {
    return { ok: false, error: "path_not_found" };
  }
  if (!stat.isFile() && !stat.isDirectory()) {
    return { ok: false, error: "unsupported_path_type" };
  }

  if (typeof workspaceRoot === "string" && workspaceRoot.length > 0) {
    const realRoot = realpathSafe(workspaceRoot, fsImpl);
    if (!realRoot || !isWithinRoot(realRoot, realTarget, platform)) {
      return { ok: false, error: "path_outside_workspace" };
    }
  }

  let validLine;
  if (line !== undefined && line !== null) {
    if (typeof line !== "number" || !Number.isInteger(line) || line < 1 || line > MAX_LINE) {
      return { ok: false, error: "invalid_line_number" };
    }
    validLine = line;
  }

  let validColumn;
  if (column !== undefined && column !== null) {
    if (typeof column !== "number" || !Number.isInteger(column) || column < 1 || column > MAX_COLUMN) {
      return { ok: false, error: "invalid_column_number" };
    }
    validColumn = column;
  }

  return {
    ok: true,
    realPath: realTarget,
    isDirectory: stat.isDirectory(),
    line: validLine,
    column: validColumn,
  };
}

/**
 * Builds the argv array for `execFile` (never a shell command string).
 */
function buildEditorArgs(editorId, { realPath, isDirectory, line, column }) {
  if (editorId === "vscode" || editorId === "cursor") {
    if (!isDirectory && line !== undefined) {
      const target = column !== undefined ? `${realPath}:${line}:${column}` : `${realPath}:${line}`;
      return ["--reuse-window", "--goto", target];
    }
    return [realPath];
  }
  if (editorId === "zed") {
    if (!isDirectory && line !== undefined) {
      const target = column !== undefined ? `${realPath}:${line}:${column}` : `${realPath}:${line}`;
      return [target];
    }
    return [realPath];
  }
  if (editorId === "explorer") {
    if (isDirectory) return [realPath];
    return [`/select,${realPath}`];
  }
  return null;
}

/**
 * Safely opens a file (optionally at line/column) or folder in an external editor.
 * Uses `execFile` ONLY with `shell: false`.
 */
function openInExternalEditor(input, options = {}) {
  const {
    workspaceRoot,
    env = process.env,
    platform = process.platform,
    fsImpl = fs,
    execFileImpl = childProcess.execFile,
  } = options;

  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return Promise.resolve({ ok: false, error: "invalid_request" });
  }
  const editorId = typeof input.editorId === "string" ? input.editorId.trim().toLowerCase() : "";
  const spec = EDITOR_SPECS.find((s) => s.id === editorId);
  if (!spec) {
    return Promise.resolve({ ok: false, error: "unknown_editor" });
  }

  const executable = resolveEditorExecutable(spec, { env, platform, fsImpl });
  if (!executable) {
    return Promise.resolve({ ok: false, error: "editor_not_installed" });
  }
  // Security belt-and-suspenders: never allow a batch/cmd script into execFile.
  if (/\.(?:cmd|bat|ps1|vbs|js|wsf)$/i.test(executable)) {
    return Promise.resolve({ ok: false, error: "unsafe_editor_executable" });
  }

  const checked = validateOpenTarget({
    targetPath: input.path,
    line: input.line,
    column: input.column,
    workspaceRoot,
    platform,
    fsImpl,
  });
  if (!checked.ok) {
    return Promise.resolve({ ok: false, error: checked.error });
  }

  const args = buildEditorArgs(editorId, checked);
  if (!args) {
    return Promise.resolve({ ok: false, error: "unknown_editor" });
  }

  return new Promise((resolve) => {
    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    try {
      const child = execFileImpl(
        executable,
        args,
        {
          shell: false,
          windowsHide: true,
        },
        (error) => {
          // On Windows, explorer.exe commonly exits with code 1 even on success.
          if (error && editorId !== "explorer") {
            done({ ok: false, error: error.code || error.message || "launch_failed" });
          } else {
            done({ ok: true });
          }
        },
      );
      if (child && typeof child.once === "function") {
        child.once("error", (error) => {
          done({ ok: false, error: error?.code || error?.message || "launch_failed" });
        });
        // GUI editors detach immediately and stay running; resolve once spawned cleanly.
        child.once("spawn", () => {
          if (typeof child.unref === "function") child.unref();
          done({ ok: true });
        });
      } else {
        done({ ok: true });
      }
    } catch (error) {
      done({ ok: false, error: error?.code || error?.message || "launch_failed" });
    }
  });
}

module.exports = {
  EDITOR_SPECS,
  detectExternalEditors,
  resolveEditorExecutable,
  validateOpenTarget,
  buildEditorArgs,
  openInExternalEditor,
};
