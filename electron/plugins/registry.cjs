"use strict";

// Plugin registry: finds plugins in the three roots, validates them, keeps their state and builds
// the snapshot the renderer reads and the contributions Pi is started with.
//
//   built-in  <resources>/plugins/<id>             read-only, shipped with the app
//   user      <userData>/plugins/<id>              installed copies (Install from folder…)
//   project   <workspace>/.beichen/plugins/<id>    declarative only, and only in a trusted workspace
//
// State lives in <userData>/plugins/state.json, written atomically:
//   { version: 1, enabled: {id: bool}, approvals: {id: {manifestSha256, filesSha256, capabilities}},
//     settings: {"<id>.<key>": value}, restricted: bool }
// Declarative contributions need no approval. Executable ones (Pi extensions, MCP servers) run only
// with an approval whose manifest and file hashes match the plugin as it is now; any change sends the
// plugin back to "needs-approval". One broken plugin never hides or blocks another.

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { readState, updateState } = require("../config/atomic-json.cjs");
const { compare, parseVersion } = require("./semver.cjs");
const {
  MANIFEST, PLUGIN_ID, scanTree, settingValueFits, treeDigest, validateManifest, validCapability, within,
} = require("./manifest.cjs");

const STATE_VERSION = 1;
const MAX_PLUGINS_PER_ROOT = 200;

function issue(code, detail) { return Object.assign(new Error(detail ? `${code}: ${detail}` : code), { code }); }
const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const realpath = (location) => { try { return fs.realpathSync.native(location); } catch { return undefined; } };
/** Localized display text: the string for non-UI uses (English first), plus the per-language map for the UI. */
const pick = (value, fallback = "") => typeof value === "string" ? value : isRecord(value) ? value.en ?? value.zh ?? fallback : fallback;
const sideOf = (fields) => {
  const entries = Object.entries(fields).filter(([, value]) => isRecord(value));
  return entries.length ? { i18n: Object.fromEntries(entries) } : {};
};
const sameSet = (left, right) => left.length === right.length && [...left].sort().join("\n") === [...right].sort().join("\n");

function createPluginRegistry({ builtinRoot, userRoot, backupRoot, appVersion, clock = Date.now, vault }) {
  for (const [name, value] of Object.entries({ userRoot, backupRoot })) {
    if (typeof value !== "string" || !path.isAbsolute(value)) throw issue("plugin_root_required", name);
  }
  const stateFile = path.join(userRoot, "state.json");

  function readPluginState() {
    const value = readState(stateFile).value;
    return {
      enabled: isRecord(value.enabled) ? value.enabled : {},
      approvals: isRecord(value.approvals) ? value.approvals : {},
      settings: isRecord(value.settings) ? value.settings : {},
      restricted: value.restricted === true,
    };
  }
  function writePluginState(change) {
    fs.mkdirSync(userRoot, { recursive: true });
    return updateState(stateFile, (current) => {
      const base = {
        version: STATE_VERSION,
        enabled: isRecord(current.enabled) ? current.enabled : {},
        approvals: isRecord(current.approvals) ? current.approvals : {},
        settings: isRecord(current.settings) ? current.settings : {},
        restricted: current.restricted === true,
      };
      return { ...base, ...change(base) };
    }).value;
  }

  function folders(root) {
    const real = root && realpath(root);
    if (!real) return [];
    let entries;
    try { entries = fs.readdirSync(real, { withFileTypes: true }); } catch { return []; }
    return entries.filter((entry) => !entry.name.startsWith(".") && (entry.isDirectory() || entry.isSymbolicLink()))
      .map((entry) => entry.name).sort().slice(0, MAX_PLUGINS_PER_ROOT).map((name) => ({ name, folder: path.join(real, name) }));
  }

  function projectRoot(workspace) {
    if (typeof workspace !== "string" || !path.isAbsolute(workspace)) return undefined;
    return path.join(workspace, ".beichen", "plugins");
  }

  /** Validate one folder into a plugin entry; an error never escapes. */
  function load(scope, name, folder) {
    let validation;
    try { validation = validateManifest(folder, { scope, appVersion }); }
    catch (error) {
      validation = { problems: [{ severity: "error", message: `Could not read the plugin: ${error?.message ?? error}` }], themes: [], commands: [],
        skills: [], promptTemplates: [], keybindings: [], settings: [], extensions: [], mcpServers: [], capabilities: [], inventory: [],
        executable: false, compatible: true, manifestSha256: "" };
    }
    let info;
    try { info = fs.lstatSync(folder); } catch { /* reported by validation */ }
    if (info?.isSymbolicLink()) validation.problems.push({ severity: "error", message: "The plugin folder is a link; plugins must be real folders." });
    const manifestId = typeof validation.manifest?.id === "string" ? validation.manifest.id : undefined;
    const id = manifestId && PLUGIN_ID.test(manifestId) ? manifestId : name;
    if (manifestId && manifestId !== name) {
      validation.problems.push({ severity: "error", pointer: "/id", message: `The folder is named "${name}" but the manifest id is "${manifestId}".` });
    }
    if (scope === "project" && validation.executable) {
      validation.problems.push({ severity: "warning", pointer: "/contributes",
        message: "Project plugins are declarative only: their extensions and MCP servers are not run." });
    }
    return { scope, id, folder: validation.root ?? folder, validation };
  }

  function discover(context = {}) {
    const entries = [];
    const seen = new Map();
    const add = (entry) => {
      const previous = seen.get(entry.id);
      if (previous) {
        entry.validation.problems.push({ severity: "error", pointer: "/id",
          message: `Another plugin (${previous.scope}) already uses the id "${entry.id}".` });
        entry.duplicate = true;
      } else seen.set(entry.id, entry);
      entries.push(entry);
    };
    for (const { name, folder } of folders(builtinRoot)) add(load("builtin", name, folder));
    for (const { name, folder } of folders(userRoot)) add(load("user", name, folder));
    const projectFolder = projectRoot(context.workspace);
    if (projectFolder) {
      for (const { name, folder } of folders(projectFolder)) {
        const entry = load("project", name, folder);
        entry.trusted = context.trusted === true;
        add(entry);
      }
    }
    return entries;
  }

  function filesDigest(entry) {
    // Re-hashed from the bytes on every check: size and time stamps can be forged.
    const scan = scanTree(entry.folder, { hash: true });
    if (scan.overflow || scan.escapes.length) return "";
    return treeDigest(scan);
  }

  /** Evaluate one entry against the state: status, whether its declarative and executable parts are on. */
  function evaluate(entry, state) {
    const { validation, scope, id } = entry;
    const hasErrors = validation.problems.some((problem) => problem.severity === "error");
    const executable = validation.executable;
    const runsCode = executable && scope !== "project";
    const stored = state.enabled[id];
    const enabled = typeof stored === "boolean" ? stored : scope === "builtin" ? !executable : false;
    let status;
    let approved = false;
    let filesSha256 = "";
    if (!validation.compatible) status = "incompatible";
    else if (hasErrors || entry.duplicate) status = "error";
    else if (scope === "project" && !entry.trusted) status = "untrusted-workspace";
    else if (!enabled) status = "disabled";
    else if (runsCode) {
      const approval = state.approvals[id];
      filesSha256 = filesDigest(entry);
      approved = isRecord(approval) && approval.manifestSha256 === validation.manifestSha256 && Boolean(filesSha256) &&
        approval.filesSha256 === filesSha256 && Array.isArray(approval.capabilities) && sameSet(approval.capabilities, validation.capabilities);
      status = approved ? "enabled" : "needs-approval";
    } else status = "enabled";
    const active = status === "enabled";
    const executableActive = active && runsCode && approved && !state.restricted;
    const problems = [...validation.problems];
    if (enabled && runsCode && !approved && isRecord(state.approvals[id]) && status === "needs-approval") {
      problems.push({ severity: "warning", message: "Changed since approval — review again." });
    }
    if (active && runsCode && state.restricted) {
      problems.push({ severity: "warning", message: "Restricted mode is on: this plugin's extensions and MCP servers are off." });
    }
    return { ...entry, status, enabled, active, executableActive, runsCode, filesSha256, problems };
  }

  function evaluated(context) {
    const state = readPluginState();
    return { state, entries: discover(context).map((entry) => evaluate(entry, state)) };
  }

  function summary(entry) {
    const { validation } = entry;
    const manifest = isRecord(validation.manifest) ? validation.manifest : {};
    const text = (value, fallback) => typeof value === "string" && value.trim() ? value.trim().slice(0, 280) : fallback;
    const name = validation.name ?? (typeof manifest.name === "string" ? manifest.name : undefined);
    const description = validation.description ?? (typeof manifest.description === "string" ? manifest.description : undefined);
    return {
      id: entry.id,
      name: text(pick(name), entry.id).slice(0, 80),
      version: typeof manifest.version === "string" ? manifest.version.slice(0, 64) : "0.0.0",
      description: text(pick(description), ""),
      ...sideOf({ name, description }),
      ...(isRecord(manifest.author) && typeof manifest.author.name === "string"
        ? { author: { name: manifest.author.name.slice(0, 80), ...(typeof manifest.author.url === "string" && manifest.author.url.startsWith("https://") ? { url: manifest.author.url } : {}) } } : {}),
      ...(typeof manifest.homepage === "string" && manifest.homepage.startsWith("https://") ? { homepage: manifest.homepage } : {}),
      ...(validation.icon ? { icon: validation.icon } : {}),
      scope: entry.scope,
      status: entry.status,
      enabled: entry.enabled,
      path: entry.folder,
      capabilities: validation.capabilities,
      contributes: {
        themes: validation.themes.length, commands: validation.commands.length, skills: validation.skills.length,
        promptTemplates: validation.promptTemplates.length, keybindings: validation.keybindings.length, settings: validation.settings.length,
        extensions: validation.extensions.length, mcpServers: validation.mcpServers.length,
      },
      executable: validation.executable,
      problems: entry.problems,
      // Additive fields (see src/plugins/pluginTypes.ts): what it adds, and whether its code runs now.
      inventory: validation.inventory.map((item) => ({ ...item, label: pick(item.label, item.id), ...sideOf({ label: item.label }) })),
      executableActive: entry.executableActive,
      manifestSha256: validation.manifestSha256,
      executables: executablesOf(entry),
    };
  }

  function executablesOf(entry) {
    const relative = (absolute) => path.relative(entry.folder, absolute).replaceAll("\\", "/");
    return [
      ...entry.validation.extensions.map((extension) => ({ kind: "extension", id: extension.id,
        detail: relative(extension.entry) + (extension.tools.length ? ` · tools: ${extension.tools.join(", ")}` : "") })),
      ...entry.validation.mcpServers.map((server) => ({ kind: "mcp", id: server.id, detail: [server.command, ...server.args].join(" ") })),
      ...(entry.validation.executableSkills ?? []).map((item) => ({ kind: "skill", id: relative(item.folder),
        detail: item.files.slice(0, 8).join(", ") + (item.files.length > 8 ? ` … +${item.files.length - 8}` : "") })),
    ];
  }

  function snapshot(context = {}) {
    const { state, entries } = evaluated(context);
    const active = entries.filter((entry) => entry.active);
    return {
      plugins: entries.map(summary),
      // A project plugin's theme is never offered, so opening a repository can never restyle the app.
      themes: active.filter((entry) => entry.scope !== "project").flatMap((entry) => entry.validation.themes.map((theme) => ({
        id: `plugin:${entry.id}/${theme.id}`, pluginId: entry.id, label: pick(theme.label, theme.id), ...sideOf({ label: theme.label }),
        mode: theme.mode, tokens: { ...theme.tokens } }))),
      commands: active.flatMap((entry) => entry.validation.commands.map((command) => ({
        pluginId: entry.id, name: `${entry.id}:${command.id}`, title: pick(command.title, command.id),
        ...(command.description ? { description: pick(command.description) } : {}), ...(command.argumentHint ? { argumentHint: command.argumentHint } : {}),
        ...sideOf({ title: command.title, description: command.description }),
        body: command.body }))),
      keybindings: active.flatMap((entry) => entry.validation.keybindings.map((binding) => ({
        pluginId: entry.id, command: `plugin:${entry.id}:${binding.command}`, key: binding.key }))),
      settings: active.flatMap((entry) => entry.validation.settings.map((setting) => {
        const key = `${entry.id}.${setting.key}`;
        const stored = state.settings[key];
        const base = { pluginId: entry.id, key, type: setting.type, title: pick(setting.title, setting.key),
          ...(setting.description ? { description: pick(setting.description) } : {}), ...sideOf({ title: setting.title, description: setting.description }),
          default: setting.default, ...(setting.enum ? { enum: setting.enum } : {}) };
        // A sensitive value never leaves the main process; the renderer only learns whether one is set.
        if (setting.sensitive) return { ...base, sensitive: true, value: "", hasValue: isRecord(stored) && typeof stored.sealed === "string" };
        return { ...base, value: settingValueFits(setting, stored) ? stored : setting.default };
      })),
      restricted: state.restricted,
      userRoot,
    };
  }

  /** Arguments and tool names a Pi process for this workspace starts with. */
  function piContributions(context = {}) {
    const { state, entries } = evaluated(context);
    const args = [];
    const tools = [];
    for (const entry of entries.filter((item) => item.active)) {
      const codeAllowed = entry.executableActive && !state.restricted && entry.scope !== "project";
      // A skill or prompt folder that ships non-Markdown files counts as code: it loads only when approved.
      const executableFolders = new Set((entry.validation.executableSkills ?? []).map((item) => item.folder));
      for (const folder of entry.validation.skills) if (codeAllowed || !executableFolders.has(folder)) args.push("--skill", folder);
      for (const folder of entry.validation.promptTemplates) if (codeAllowed || !executableFolders.has(folder)) args.push("--prompt-template", folder);
      if (!codeAllowed) continue;
      for (const extension of entry.validation.extensions) {
        args.push("--extension", extension.entry);
        tools.push(...extension.tools);
      }
    }
    return { args, tools: [...new Set(tools)] };
  }

  /** MCP servers of approved, enabled, non-project plugins (none in restricted mode). */
  function mcpServers(context = {}) {
    const { state, entries } = evaluated(context);
    if (state.restricted) return [];
    return entries.filter((entry) => entry.executableActive && entry.scope !== "project").flatMap((entry) =>
      entry.validation.mcpServers.map((server) => ({ pluginId: entry.id, serverId: server.id, id: `${entry.id}.${server.id}`,
        command: server.command, args: server.args, env: resolveEnvironment(entry, server.env, state), cwd: entry.folder })));
  }

  function settingValue(entry, key, state) {
    const setting = entry.validation.settings.find((item) => item.key === key);
    if (!setting) return "";
    const stored = state.settings[`${entry.id}.${key}`];
    if (setting.sensitive) {
      if (!isRecord(stored) || typeof stored.sealed !== "string" || !vault) return "";
      try { return vault.open(stored.sealed); } catch { return ""; }
    }
    return String(settingValueFits(setting, stored) ? stored : setting.default);
  }

  function resolveEnvironment(entry, env, state) {
    return Object.fromEntries(Object.entries(env).map(([name, value]) =>
      [name, value.replace(/\$\{setting:([a-zA-Z][a-zA-Z0-9_-]{0,47})\}/g, (_match, key) => settingValue(entry, key, state))]));
  }

  function find(id, context) {
    if (typeof id !== "string" || !PLUGIN_ID.test(id)) throw issue("plugin_request_invalid");
    const { state, entries } = evaluated(context);
    const entry = entries.find((item) => item.id === id && !item.duplicate);
    if (!entry) throw issue("plugin_not_found", id);
    return { state, entry };
  }

  function describe(id, context) {
    const { entry } = find(id, context);
    return { manifestSha256: entry.validation.manifestSha256, filesSha256: entry.runsCode ? filesDigest(entry) : "",
      capabilities: entry.validation.capabilities, executables: executablesOf(entry) };
  }

  function setEnabled(id, enabled, approval, context) {
    if (typeof enabled !== "boolean") throw issue("plugin_request_invalid");
    const { entry } = find(id, context);
    if (enabled) {
      if (!entry.validation.compatible) throw issue("plugin_incompatible", id);
      if (entry.problems.some((problem) => problem.severity === "error") || entry.duplicate) throw issue("plugin_invalid", id);
      if (entry.scope === "project" && !entry.trusted) throw issue("plugin_workspace_untrusted", id);
    }
    if (enabled && entry.runsCode) {
      // The disclosure the person saw must match the plugin as it is now, byte for byte.
      if (!isRecord(approval) || approval.manifestSha256 !== entry.validation.manifestSha256 || !Array.isArray(approval.capabilities) ||
          !sameSet(approval.capabilities, entry.validation.capabilities)) throw issue("plugin_approval_mismatch", id);
      const filesSha256 = filesDigest(entry);
      // The tree hash the disclosure showed is required and must still match the bytes on disk now.
      if (typeof approval.filesSha256 !== "string") throw issue("plugin_approval_incomplete", id);
      if (!filesSha256 || approval.filesSha256 !== filesSha256) throw issue("plugin_approval_mismatch", id);
      writePluginState((state) => ({
        enabled: { ...state.enabled, [id]: true },
        approvals: { ...state.approvals, [id]: { manifestSha256: entry.validation.manifestSha256, filesSha256,
          capabilities: [...entry.validation.capabilities], approvedAt: clock() } },
      }));
    } else {
      writePluginState((state) => {
        const approvals = { ...state.approvals };
        // Turning an executable plugin off forgets its approval: turning it on again shows the disclosure again.
        if (!enabled) delete approvals[id];
        return { enabled: { ...state.enabled, [id]: enabled }, approvals };
      });
    }
    return snapshot(context);
  }

  function setRestricted(restricted, context) {
    if (typeof restricted !== "boolean") throw issue("plugin_request_invalid");
    writePluginState(() => ({ restricted }));
    return snapshot(context);
  }

  function setSetting(key, value, context) {
    if (typeof key !== "string" || key.length > 120) throw issue("plugin_request_invalid");
    const dot = key.indexOf(".");
    const pluginId = key.slice(0, dot);
    const local = key.slice(dot + 1);
    if (dot < 1) throw issue("plugin_request_invalid");
    const { entry } = find(pluginId, context);
    const setting = entry.validation.settings.find((item) => item.key === local);
    if (!setting || !settingValueFits(setting, value)) throw issue("plugin_setting_invalid", key);
    let stored = value;
    if (setting.sensitive) {
      // Sensitive values are sealed with the OS credential store (Electron safeStorage), never kept as plain text.
      if (!vault) throw issue("plugin_secure_storage_unavailable");
      stored = value === "" ? undefined : { sealed: vault.seal(value) };
    }
    writePluginState((state) => {
      const settings = { ...state.settings };
      if (stored === undefined) delete settings[key]; else settings[key] = stored;
      return { settings };
    });
    return snapshot(context);
  }

  /** Copy a validated plugin folder into the user root. Same id = update; anything else already there is refused. */
  function install(source, context, { allowDowngrade = false } = {}) {
    if (typeof source !== "string" || !path.isAbsolute(source)) throw issue("plugin_request_invalid");
    const sourceRoot = realpath(source);
    if (!sourceRoot) throw issue("plugin_source_unavailable");
    const userReal = (fs.mkdirSync(userRoot, { recursive: true }), realpath(userRoot));
    if (within(sourceRoot, userReal) || within(userReal, sourceRoot)) throw issue("plugin_source_inside_plugins");
    if (builtinRoot && realpath(builtinRoot) && within(realpath(builtinRoot), sourceRoot)) throw issue("plugin_source_builtin");
    const checked = validateManifest(sourceRoot, { scope: "user", appVersion });
    const errors = checked.problems.filter((problem) => problem.severity === "error");
    if (errors.length) throw Object.assign(issue("plugin_invalid", errors.map((problem) => `${problem.pointer || "/"} ${problem.message}`).join("; ")),
      { problems: checked.problems });
    const id = checked.manifest.id;
    const scan = scanTree(sourceRoot);
    if (scan.links.length) throw issue("plugin_source_links", scan.links.slice(0, 3).join(", "));
    if (scan.overflow) throw issue("plugin_source_too_large", scan.overflow);
    const others = discover(context).filter((entry) => entry.id === id && entry.scope !== "user");
    if (others.length) throw issue("plugin_id_taken", id);

    const target = path.join(userReal, id);
    // Same id, lower version: a downgrade happens only after the person confirms it.
    const installed = discover(context).find((entry) => entry.id === id && entry.scope === "user");
    const installedVersion = parseVersion(installed?.validation.manifest?.version);
    const incomingVersion = parseVersion(checked.manifest.version);
    if (installedVersion && incomingVersion && compare(incomingVersion, installedVersion) < 0 && !allowDowngrade) {
      return { downgrade: { id, from: installed.validation.manifest.version, to: checked.manifest.version } };
    }
    const staging = path.join(userReal, `.staging-${id}-${crypto.randomBytes(6).toString("hex")}`);
    assertInside(userReal, target);
    assertInside(userReal, staging);
    try {
      fs.mkdirSync(staging);
      for (const file of scan.files) {
        const from = path.join(sourceRoot, ...file.path.split("/"));
        const to = path.join(staging, ...file.path.split("/"));
        assertInside(staging, to);
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
      }
      const staged = validateManifest(staging, { scope: "user", appVersion });
      if (staged.problems.some((problem) => problem.severity === "error") || staged.manifest?.id !== id ||
          staged.manifestSha256 !== checked.manifestSha256) throw issue("plugin_changed_during_install", id);
      const existing = fs.lstatSync(target, { throwIfNoEntry: false });
      if (existing) {
        if (existing.isSymbolicLink() || !existing.isDirectory()) throw issue("plugin_target_occupied", id);
        let previousId;
        try { previousId = JSON.parse(fs.readFileSync(path.join(target, MANIFEST), "utf8")).id; } catch { /* below */ }
        // Never replace a folder that is not this plugin (a different or unreadable manifest).
        if (previousId !== id) throw issue("plugin_target_occupied", id);
        moveToBackup(target, id);
      }
      fs.renameSync(staging, target);
    } catch (error) {
      removeInside(userReal, staging);
      throw error;
    }
    // A fresh declarative plugin is on; an executable one waits for its disclosure. An update keeps the
    // choice, and the approval hashes decide whether code may still run.
    writePluginState((state) => (typeof state.enabled[id] === "boolean" ? {} : { enabled: { ...state.enabled, [id]: !checked.executable } }));
    return { snapshot: snapshot(context), installed: id };
  }

  function uninstall(id, context, { keepData = false } = {}) {
    const { entry } = find(id, context);
    if (entry.scope !== "user") throw issue("plugin_not_removable", id);
    const userReal = realpath(userRoot);
    const target = path.join(userReal, id);
    const info = fs.lstatSync(target, { throwIfNoEntry: false });
    if (!info || info.isSymbolicLink() || !info.isDirectory()) throw issue("plugin_not_found", id);
    const resolved = realpath(target);
    if (!resolved || path.dirname(resolved).toLowerCase() !== userReal.toLowerCase() || path.basename(resolved) !== id) throw issue("plugin_path_unsafe", id);
    const backup = moveToBackup(resolved, id);
    removeInside(realpath(backupRoot), backup);
    writePluginState((state) => {
      const enabled = { ...state.enabled };
      const approvals = { ...state.approvals };
      delete enabled[id];
      delete approvals[id];
      // "Keep plugin data" keeps its settings for a later reinstall; the approval is always forgotten.
      const settings = keepData ? state.settings : Object.fromEntries(Object.entries(state.settings).filter(([key]) => !key.startsWith(`${id}.`)));
      return { enabled, approvals, settings };
    });
    return snapshot(context);
  }

  function moveToBackup(folder, id) {
    fs.mkdirSync(backupRoot, { recursive: true });
    const backupReal = realpath(backupRoot);
    const destination = path.join(backupReal, `${id}-${clock()}-${crypto.randomBytes(4).toString("hex")}`);
    assertInside(backupReal, destination);
    fs.renameSync(folder, destination);
    return destination;
  }

  function folderFor(id, context) {
    if (id === undefined) return (fs.mkdirSync(userRoot, { recursive: true }), realpath(userRoot));
    return find(id, context).entry.folder;
  }

  return Object.freeze({
    stateFile, snapshot, piContributions, mcpServers, describe, setEnabled, setRestricted, setSetting, install, uninstall, folderFor,
    discover: (context) => evaluated(context).entries,
  });
}

function assertInside(root, target) {
  if (!root || !path.isAbsolute(target) || !within(root, target) || path.resolve(target) === path.resolve(root)) throw issue("plugin_path_unsafe");
}

/** Recursive delete, only for a path strictly inside `root` (checked after resolving both). */
function removeInside(root, target) {
  const resolvedRoot = root && realpath(root);
  if (!resolvedRoot || !fs.existsSync(target)) return;
  const resolved = realpath(target);
  if (!resolved || !within(resolvedRoot, resolved) || resolved.toLowerCase() === resolvedRoot.toLowerCase()) throw issue("plugin_path_unsafe");
  fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 3 });
}

module.exports = { createPluginRegistry, removeInside, validCapability };
