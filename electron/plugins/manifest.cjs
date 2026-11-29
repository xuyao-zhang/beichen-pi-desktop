"use strict";

// Strict validation of beichen-plugin.json (docs/REDESIGN_SPEC.md §6.2, docs/PLUGINS.md).
//
// A manifest is read from a plugin folder and checked completely: every problem is reported with a
// JSON pointer, unknown keys are errors, and every path it names is resolved with realpath and must
// stay inside the plugin folder. Nothing here runs plugin code; the result describes what the plugin
// would add so the registry can decide what to enable and the manager can show it.

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { parseVersion, satisfies, validRange } = require("./semver.cjs");
const { contrast, parseColour } = require("./colour.cjs");

const MANIFEST = "beichen-plugin.json";
const PLUGIN_ID = /^[a-z0-9][a-z0-9-]{1,63}$/;
const LOCAL_ID = /^[a-z0-9][a-z0-9-]{0,47}$/;
const SETTING_KEY = /^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/;
const TOOL_NAME = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const HOST = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
const RESERVED_PREFIX = "beichen-";

const LIMITS = Object.freeze({
  manifestBytes: 64 * 1024,
  commandBytes: 64 * 1024,
  iconBytes: 128 * 1024,
  entryBytes: 4 * 1024 * 1024,
  treeBytes: 64 * 1024 * 1024,
  treeEntries: 4000,
  treeDepth: 16,
  themes: 16,
  commands: 64,
  folders: 16,
  keybindings: 64,
  settings: 64,
  extensions: 8,
  mcpServers: 8,
  capabilities: 32,
});

// Colour tokens a theme may set: the palette roles of §3.3 plus status and syntax colours.
const THEME_TOKENS = new Set([
  "--wb-canvas", "--wb-sidebar", "--wb-panel", "--wb-raised", "--wb-hover", "--wb-selected", "--wb-border", "--wb-strong-border",
  "--wb-text", "--wb-muted", "--wb-meta", "--wb-accent", "--wb-accent-hover", "--wb-accent-text", "--wb-accent-ink", "--wb-focus",
  "--wb-link", "--wb-selection", "--wb-quote", "--wb-scroll-thumb", "--wb-overlay",
  "--wb-code-bg", "--wb-code-text", "--wb-code-border", "--wb-inline-code-bg", "--wb-inline-code-text",
  "--wb-syn-keyword", "--wb-syn-string", "--wb-syn-number", "--wb-syn-comment", "--wb-syn-function", "--wb-syn-type", "--wb-syn-constant",
  // Round-4 roles (design direction tokens.css).
  "--wb-bubble", "--wb-titlebar", "--wb-accent-fg", "--wb-accent-soft", "--wb-border-hover", "--wb-code-header", "--wb-tooltip-bg", "--wb-tooltip-text",
  "--wb-syn-punct",
]);

// Status colours and the on-colours of state badges are the host's: a plugin cannot make a failure look benign.
const STATUS_TOKENS = new Set(["--wb-good", "--wb-wait", "--wb-fail", "--wb-info", "--wb-warning", "--wb-danger", "--wb-success",
  "--wb-good-text", "--wb-wait-text", "--wb-fail-text", "--wb-info-text"]);
// Tokens that may be translucent; every other theme colour must be opaque so its contrast is what you see.
const TRANSLUCENT_TOKENS = new Set(["--wb-selection", "--wb-scroll-thumb", "--wb-overlay"]);
// The palette a theme of each mode starts from (docs/REDESIGN_SPEC.md §3.3), used to check pairs a plugin only half sets.
const BASE_PALETTES = {
  dark: { "--wb-canvas": "#1c1c1b", "--wb-sidebar": "#171716", "--wb-panel": "#1f1f1e", "--wb-raised": "#262625", "--wb-hover": "#2e2d2b",
    "--wb-selected": "#34322f", "--wb-border": "#2f2e2c", "--wb-strong-border": "#7a7770", "--wb-text": "#ecebe7", "--wb-muted": "#b5b2ab",
    "--wb-meta": "#8f8b84", "--wb-accent": "#d97757", "--wb-accent-text": "#1c1c1b", "--wb-code-bg": "#161513", "--wb-code-text": "#e6ddcf" },
  light: { "--wb-canvas": "#faf9f6", "--wb-sidebar": "#f3f1ec", "--wb-panel": "#f6f4ef", "--wb-raised": "#ffffff", "--wb-hover": "#ecebe5",
    "--wb-selected": "#e6e3db", "--wb-border": "#e6e3dc", "--wb-strong-border": "#8f897e", "--wb-text": "#1f1e1c", "--wb-muted": "#57544e",
    "--wb-meta": "#6f6b64", "--wb-accent": "#b85a35", "--wb-accent-text": "#ffffff", "--wb-code-bg": "#f3f1ec", "--wb-code-text": "#1f1e1c" },
};
const SURFACES = ["--wb-canvas", "--wb-sidebar", "--wb-panel", "--wb-raised", "--wb-hover", "--wb-selected"];
const SYNTAX = ["--wb-syn-keyword", "--wb-syn-string", "--wb-syn-number", "--wb-syn-comment", "--wb-syn-function", "--wb-syn-type", "--wb-syn-constant", "--wb-syn-punct"];
/** [foreground, background, minimum ratio] pairs every plugin theme must meet. */
const CONTRAST_PAIRS = [
  ...["--wb-text", "--wb-muted", "--wb-meta"].flatMap((text) => SURFACES.map((surface) => [text, surface, 4.5])),
  ["--wb-text", "--wb-bubble", 4.5], ["--wb-text", "--wb-titlebar", 4.5], ["--wb-tooltip-text", "--wb-tooltip-bg", 4.5],
  ...["--wb-link", "--wb-accent-ink", "--wb-accent-fg"].flatMap((text) => ["--wb-canvas", "--wb-raised"].map((surface) => [text, surface, 4.5])),
  ["--wb-accent-text", "--wb-accent", 4.5],
  ["--wb-code-text", "--wb-code-bg", 4.5], ...SYNTAX.map((token) => [token, "--wb-code-bg", 4.5]),
  ["--wb-inline-code-text", "--wb-inline-code-bg", 4.5],
  ["--wb-strong-border", "--wb-canvas", 3], ["--wb-strong-border", "--wb-raised", 3], ["--wb-focus", "--wb-canvas", 3],
];
const BASE_FALLBACK = { "--wb-link": "--wb-accent", "--wb-accent-ink": "--wb-accent", "--wb-accent-fg": "--wb-accent", "--wb-bubble": "--wb-raised",
  "--wb-titlebar": "--wb-sidebar", "--wb-tooltip-bg": "--wb-text", "--wb-tooltip-text": "--wb-canvas", "--wb-inline-code-bg": "--wb-hover",
  "--wb-inline-code-text": "--wb-text", "--wb-focus": "--wb-accent", ...Object.fromEntries(SYNTAX.map((token) => [token, "--wb-code-text"])) };

// Chords a plugin can never bind (safety and editing keys), whatever the host or the person uses.
const PROTECTED_KEYS = new Set(["escape", "enter", "ctrl+c", "ctrl+v", "ctrl+x", "ctrl+z", "ctrl+a", "ctrl+k", "ctrl+shift+m", "f6", "shift+f6",
  "alt+f4", "ctrl+shift+z", "ctrl+y", "ctrl+w", "ctrl+q", "ctrl+r", "ctrl+shift+i", "f5", "f11", "f12"]);
// Windows device names that open devices instead of files, in any case and with any extension.
const DEVICE_NAME = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(?:\.[^.]*)?$/i;

const CAPABILITIES = new Set(["fs.read.workspace", "fs.write.workspace", "fs.read.outside", "exec.process", "mcp.stdio", "mcp.http"]);

const KEYS = {
  root: ["schemaVersion", "id", "version", "name", "description", "author", "homepage", "icon", "hostVersion", "capabilities", "contributes"],
  author: ["name", "url"],
  contributes: ["themes", "commands", "promptTemplates", "skills", "keybindings", "settings", "extensions", "mcpServers"],
  theme: ["id", "label", "mode", "tokens"],
  command: ["id", "title", "description", "argumentHint", "file"],
  keybinding: ["command", "key"],
  setting: ["key", "type", "title", "description", "default", "enum", "sensitive"],
  extension: ["id", "entry", "tools"],
  mcpServer: ["id", "command", "args", "env"],
};

const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const sha256 = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
const pointerPart = (part) => String(part).replaceAll("~", "~0").replaceAll("/", "~1");
const pointerOf = (parts) => parts.length ? "/" + parts.map(pointerPart).join("/") : "";

/** A value is an allowed colour literal (#hex, rgb(), hsl(), oklch()), at most 64 characters, with no var(), url() or expressions. */
function safeColour(value) {
  return Boolean(parseColour(value));
}

/** Problems with a theme's colours: opacity and the contrast pairs of CONTRAST_PAIRS, as [token, message] entries. */
function themeContrastProblems(tokens, mode) {
  const problems = [];
  const palette = { ...BASE_PALETTES[mode] };
  for (const [token, value] of Object.entries(tokens)) palette[token] = value;
  const resolve = (token) => palette[token] ?? (BASE_FALLBACK[token] ? resolve(BASE_FALLBACK[token]) : undefined);
  for (const [token, value] of Object.entries(tokens)) {
    if (!TRANSLUCENT_TOKENS.has(token) && parseColour(value).alpha < 1) problems.push([token, "Must be an opaque colour."]);
  }
  for (const [foreground, background, minimum] of CONTRAST_PAIRS) {
    if (!(foreground in tokens) && !(background in tokens)) continue;
    const fg = resolve(foreground);
    const bg = resolve(background);
    if (!fg || !bg) continue;
    const ratio = contrast(fg, bg);
    if (ratio + 1e-9 < minimum) {
      problems.push([foreground in tokens ? foreground : background,
        `${foreground} on ${background} has contrast ${ratio.toFixed(2)}:1; at least ${minimum}:1 is required.`]);
    }
  }
  return problems;
}

/** The plain-language capability check used by the validator and the IPC layer. */
function validCapability(value) {
  if (typeof value !== "string" || value.length > 300) return false;
  if (CAPABILITIES.has(value)) return true;
  if (value.startsWith("net.host:")) return HOST.test(value.slice("net.host:".length));
  if (value.startsWith("env.read:")) return ENV_NAME.test(value.slice("env.read:".length));
  return false;
}

/** Normalise "Ctrl+Alt+R" to "ctrl+alt+r"; undefined when it is not a chord a plugin may bind. */
function normalizeKey(value) {
  if (typeof value !== "string" || value.length > 40) return undefined;
  const parts = value.toLowerCase().split("+").map((part) => part.trim());
  const key = parts.pop();
  const modifiers = new Set(parts.map((part) => part === "control" ? "ctrl" : part === "cmd" || part === "meta" || part === "mod" ? "ctrl" : part === "option" ? "alt" : part));
  if (![...modifiers].every((part) => ["ctrl", "alt", "shift"].includes(part)) || modifiers.size !== parts.length) return undefined;
  if (!key || !/^(?:[a-z0-9]|f(?:[1-9]|1[0-2])|[[\];',./`=-])$/.test(key)) return undefined;
  // Plain typing keys stay with the text fields: a binding needs Ctrl or Alt unless it is a function key.
  if (!modifiers.has("ctrl") && !modifiers.has("alt") && !/^f\d+$/.test(key)) return undefined;
  return [...["ctrl", "alt", "shift"].filter((part) => modifiers.has(part)), key].join("+");
}

function within(root, target) {
  const relative = path.relative(root, target);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function realpath(location) {
  try { return fs.realpathSync.native(location); } catch { return undefined; }
}

/** A file or folder name that Windows treats specially: alternate data streams, device names, trailing dots or spaces. */
function unsafeName(name) {
  return name.includes(":") || DEVICE_NAME.test(name) || /[. ]$/.test(name) || /[\u0000-\u001f<>"|?*]/.test(name);
}

/**
 * Walk a plugin folder. Plugins may not contain links of any kind (symbolic links, junctions, other
 * reparse points), device names or names that differ only by case; each is reported as an escape.
 * Limits keep a hostile folder from stalling the host.
 */
function scanTree(root, { hash = false } = {}) {
  const files = [];
  const links = [];
  const escapes = [];
  let bytes = 0;
  let entries = 0;
  let overflow;
  const realRoot = realpath(root);
  if (!realRoot) return { files, links, escapes, bytes, overflow: "unreadable" };
  const seen = new Set();
  const visit = (directory, depth) => {
    if (overflow) return;
    if (depth > LIMITS.treeDepth) { overflow = "depth"; return; }
    let names;
    try { names = fs.readdirSync(directory).sort(); } catch { overflow = "unreadable"; return; }
    for (const name of names) {
      if (++entries > LIMITS.treeEntries) { overflow = "entries"; return; }
      const location = path.join(directory, name);
      const relative = path.relative(realRoot, location).replaceAll("\\", "/");
      const folded = relative.toLowerCase();
      if (seen.has(folded)) { escapes.push(relative + " (case collision)"); continue; }
      seen.add(folded);
      if (unsafeName(name)) { escapes.push(relative + " (reserved name)"); continue; }
      let info;
      try { info = fs.lstatSync(location); } catch { escapes.push(relative + " (unreadable)"); continue; }
      if (info.isSymbolicLink()) {
        links.push(relative);
        escapes.push(relative + " (link)");
        continue;
      }
      if (info.isDirectory()) { visit(location, depth + 1); continue; }
      if (!info.isFile()) { escapes.push(relative + " (not a regular file)"); continue; }
      bytes += info.size;
      if (bytes > LIMITS.treeBytes) { overflow = "bytes"; return; }
      const entry = { path: relative, size: info.size, mtimeMs: info.mtimeMs };
      // Always from the bytes: no cache keyed by path, size or time stamps, all of which can be forged.
      if (hash) entry.sha256 = sha256(fs.readFileSync(location));
      files.push(entry);
    }
  };
  visit(realRoot, 0);
  return { root: realRoot, files, links, escapes, bytes, overflow };
}

/** SHA-256 over every file of the folder (relative path and content hash), the integrity pin for executable plugins. */
function treeDigest(scan) {
  return sha256(scan.files.map((file) => file.path + "\0" + file.sha256).join("\n"));
}

function validateManifest(folder, { scope = "user", appVersion = "0.0.0" } = {}) {
  const problems = [];
  const error = (parts, message) => problems.push({ severity: "error", pointer: pointerOf(parts), message });
  const warning = (parts, message) => problems.push({ severity: "warning", pointer: pointerOf(parts), message });
  const result = { problems, manifest: undefined, manifestSha256: "", root: undefined, executable: false, compatible: true,
    icon: undefined, themes: [], commands: [], skills: [], promptTemplates: [], keybindings: [], settings: [], extensions: [], mcpServers: [],
    capabilities: [], inventory: [] };

  const root = realpath(folder);
  let rootInfo;
  try { rootInfo = fs.lstatSync(folder); } catch { /* reported below */ }
  if (!root || !rootInfo || rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) {
    error([], "The plugin folder is missing, unreadable or a link.");
    return result;
  }
  if (/^[\\/]{2}/.test(root) || /^[\\/]{2}/.test(String(folder))) {
    error([], "Plugins must live on a local drive (no network or \\\\?\\ paths).");
    return result;
  }
  result.root = root;
  const manifestPath = path.join(root, MANIFEST);
  let manifestInfo;
  try { manifestInfo = fs.lstatSync(manifestPath); } catch { /* reported below */ }
  if (!manifestInfo || !manifestInfo.isFile() || manifestInfo.isSymbolicLink()) {
    error([], `No ${MANIFEST} in the plugin folder.`);
    return result;
  }
  if (manifestInfo.size > LIMITS.manifestBytes) {
    error([], `${MANIFEST} is larger than ${LIMITS.manifestBytes / 1024} KB.`);
    return result;
  }
  const bytes = fs.readFileSync(manifestPath);
  result.manifestSha256 = sha256(bytes);
  let manifest;
  try {
    manifest = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^﻿/, ""));
  } catch {
    error([], `${MANIFEST} is not valid UTF-8 JSON.`);
    return result;
  }
  if (!isRecord(manifest)) {
    error([], `${MANIFEST} must hold one JSON object.`);
    return result;
  }
  result.manifest = manifest;

  const strictKeys = (value, allowed, parts) => {
    for (const key of Object.keys(value)) if (!allowed.includes(key)) error([...parts, key], `Unknown key "${key}".`);
  };
  const text = (value, parts, { required = false, max = 200, label = "This value" } = {}) => {
    if (value === undefined) { if (required) error(parts, `${label} is required.`); return undefined; }
    if (typeof value !== "string" || !value.trim() || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) {
      error(parts, `${label} must be text of 1–${max} characters.`);
      return undefined;
    }
    return value.trim();
  };
  // Display text: a string, or { "en": "…", "zh": "…" } with at least one non-empty language (resolved per locale in the UI).
  const localized = (value, parts, { required = false, max = 200, label = "This value" } = {}) => {
    if (value === undefined || typeof value === "string") return text(value, parts, { required, max, label });
    if (!isRecord(value)) { error(parts, `${label} must be text or { "en": "…", "zh": "…" }.`); return undefined; }
    const keys = Object.keys(value);
    for (const key of keys) if (key !== "en" && key !== "zh") error([...parts, key], `Only "en" and "zh" are allowed in ${label}.`);
    const out = {};
    for (const key of ["en", "zh"].filter((item) => keys.includes(item))) {
      const item = text(value[key], [...parts, key], { required: true, max, label: `${label}.${key}` });
      if (item) out[key] = item;
    }
    if (!keys.some((key) => key === "en" || key === "zh")) { error(parts, `${label} needs "en" or "zh".`); return undefined; }
    return Object.keys(out).length && keys.every((key) => key === "en" || key === "zh") ? out : undefined;
  };
  const list = (value, parts, max) => {
    if (value === undefined) return [];
    if (!Array.isArray(value)) { error(parts, "Must be an array."); return []; }
    if (value.length > max) { error(parts, `At most ${max} entries.`); return value.slice(0, max); }
    return value;
  };

  // Resolve a manifest path: relative, inside the folder after realpath, of the expected kind and size.
  const resolvePath = (value, parts, { kind, maxBytes, extensions: allowedExtensions }) => {
    if (typeof value !== "string" || !value || value.length > 260 || value.includes("\0")) {
      error(parts, "Must be a relative path inside the plugin folder.");
      return undefined;
    }
    const normalized = value.replaceAll("\\", "/");
    if (normalized.startsWith("/") || /^[a-zA-Z]:/.test(normalized) || normalized.split("/").includes("..") || /^[\\/]{2}/.test(value)) {
      error(parts, "Must be a relative path inside the plugin folder (no absolute paths or \"..\").");
      return undefined;
    }
    if (normalized.split("/").some((part) => part && part !== "." && unsafeName(part))) {
      error(parts, `"${value}" uses a reserved name, a stream (":") or a trailing dot.`);
      return undefined;
    }
    const candidate = path.resolve(root, ...normalized.split("/").filter((part) => part && part !== "."));
    let info;
    try { info = fs.lstatSync(candidate); } catch {
      error(parts, `"${value}" does not exist.`);
      return undefined;
    }
    const resolved = realpath(candidate);
    if (!resolved || !within(root, resolved)) {
      error(parts, `"${value}" resolves outside the plugin folder.`);
      return undefined;
    }
    if (info.isSymbolicLink()) {
      error(parts, `"${value}" is a link; plugins may not reference links.`);
      return undefined;
    }
    if (kind === "file" ? !info.isFile() : !info.isDirectory()) {
      error(parts, `"${value}" must be a ${kind === "file" ? "file" : "folder"}.`);
      return undefined;
    }
    if (allowedExtensions && !allowedExtensions.includes(path.extname(resolved).toLowerCase())) {
      error(parts, `"${value}" must be one of: ${allowedExtensions.join(", ")}.`);
      return undefined;
    }
    if (maxBytes && info.size > maxBytes) {
      error(parts, `"${value}" is larger than ${Math.round(maxBytes / 1024)} KB.`);
      return undefined;
    }
    if (kind === "directory") {
      const scan = scanTree(resolved);
      if (scan.escapes.length) {
        error(parts, `"${value}" contains entries plugins may not have (links leave the plugin folder): ${scan.escapes.slice(0, 3).join(", ")}.`);
        return undefined;
      }
    }
    return resolved;
  };
  const relativeOf = (absolute) => path.relative(root, absolute).replaceAll("\\", "/") || ".";

  strictKeys(manifest, KEYS.root, []);
  if (manifest.schemaVersion !== 1) error(["schemaVersion"], "schemaVersion must be 1.");
  const id = typeof manifest.id === "string" ? manifest.id : undefined;
  if (!id || !PLUGIN_ID.test(id)) error(["id"], "id must match ^[a-z0-9][a-z0-9-]{1,63}$.");
  else if (scope !== "builtin" && id.startsWith(RESERVED_PREFIX)) error(["id"], `The "${RESERVED_PREFIX}" prefix is reserved for built-in plugins.`);
  if (!parseVersion(manifest.version)) error(["version"], "version must be a semantic version such as 1.0.0.");
  result.name = localized(manifest.name, ["name"], { required: true, max: 80, label: "name" });
  result.description = localized(manifest.description, ["description"], { required: true, max: 280, label: "description" });
  if (manifest.author !== undefined) {
    if (!isRecord(manifest.author)) error(["author"], "author must be an object with a name.");
    else {
      strictKeys(manifest.author, KEYS.author, ["author"]);
      text(manifest.author.name, ["author", "name"], { required: true, max: 80, label: "author.name" });
      if (manifest.author.url !== undefined && !httpsUrl(manifest.author.url)) error(["author", "url"], "author.url must be an https:// address.");
    }
  }
  if (manifest.homepage !== undefined && !httpsUrl(manifest.homepage)) error(["homepage"], "homepage must be an https:// address.");
  if (manifest.icon !== undefined) {
    const icon = resolvePath(manifest.icon, ["icon"], { kind: "file", maxBytes: LIMITS.iconBytes, extensions: [".png", ".svg"] });
    if (icon) {
      const type = path.extname(icon).toLowerCase() === ".svg" ? "image/svg+xml" : "image/png";
      result.icon = `data:${type};base64,${fs.readFileSync(icon).toString("base64")}`;
    }
  }
  if (manifest.hostVersion !== undefined) {
    if (!validRange(manifest.hostVersion)) error(["hostVersion"], "hostVersion must be a semver range such as >=1.9.0 <2.0.0.");
    else if (!satisfies(appVersion, manifest.hostVersion)) {
      result.compatible = false;
      error(["hostVersion"], `Needs 北辰 Pi ${manifest.hostVersion}; this is ${appVersion}.`);
    }
  }
  const capabilities = list(manifest.capabilities, ["capabilities"], LIMITS.capabilities);
  capabilities.forEach((capability, index) => {
    if (!validCapability(capability)) error(["capabilities", index], `Unknown capability ${JSON.stringify(capability)}.`);
    else if (!result.capabilities.includes(capability)) result.capabilities.push(capability);
  });

  const contributes = manifest.contributes ?? {};
  if (!isRecord(contributes)) error(["contributes"], "contributes must be an object.");
  else strictKeys(contributes, KEYS.contributes, ["contributes"]);
  const section = (name) => isRecord(contributes) ? list(contributes[name], ["contributes", name], LIMITS[name] ?? LIMITS.folders) : [];
  const unique = (seen, value, parts, label) => {
    if (seen.has(value)) { error(parts, `Duplicate ${label} "${value}".`); return false; }
    seen.add(value);
    return true;
  };

  const themeIds = new Set();
  section("themes").forEach((theme, index) => {
    const at = ["contributes", "themes", index];
    if (!isRecord(theme)) return error(at, "A theme must be an object.");
    strictKeys(theme, KEYS.theme, at);
    const valid = typeof theme.id === "string" && LOCAL_ID.test(theme.id);
    if (!valid) error([...at, "id"], "Theme id must match ^[a-z0-9][a-z0-9-]{0,47}$.");
    const label = localized(theme.label, [...at, "label"], { required: true, max: 60, label: "label" });
    if (theme.mode !== "light" && theme.mode !== "dark") error([...at, "mode"], 'mode must be "light" or "dark".');
    const tokens = {};
    if (!isRecord(theme.tokens) || !Object.keys(theme.tokens).length) error([...at, "tokens"], "tokens must be an object of --wb-* colours.");
    else {
      let refused = false;
      for (const [name, value] of Object.entries(theme.tokens)) {
        if (STATUS_TOKENS.has(name)) { refused = true; error([...at, "tokens", name], "Status colours belong to the host and cannot be changed by a plugin."); }
        else if (!THEME_TOKENS.has(name)) { refused = true; error([...at, "tokens", name], `"${name}" is not a theme colour token.`); }
        else if (!safeColour(value)) { refused = true; error([...at, "tokens", name], "Must be a #hex, rgb(), hsl() or oklch() literal of at most 64 characters (no var(), url() or expressions)."); }
        else tokens[name] = value;
      }
      if (theme.mode === "light" || theme.mode === "dark") {
        for (const [token, message] of themeContrastProblems(tokens, theme.mode)) { refused = true; error([...at, "tokens", token], message); }
      }
      if (refused) return;
    }
    if (valid && unique(themeIds, theme.id, [...at, "id"], "theme id") && label && (theme.mode === "light" || theme.mode === "dark") && Object.keys(tokens).length) {
      result.themes.push({ id: theme.id, label, mode: theme.mode, tokens });
      result.inventory.push({ kind: "theme", id: theme.id, label, path: `${MANIFEST}#/contributes/themes/${index}` });
    }
  });

  const commandIds = new Set();
  section("commands").forEach((command, index) => {
    const at = ["contributes", "commands", index];
    if (!isRecord(command)) return error(at, "A command must be an object.");
    strictKeys(command, KEYS.command, at);
    const valid = typeof command.id === "string" && LOCAL_ID.test(command.id);
    if (!valid) error([...at, "id"], "Command id must match ^[a-z0-9][a-z0-9-]{0,47}$.");
    const title = localized(command.title, [...at, "title"], { required: true, max: 80, label: "title" });
    const description = localized(command.description, [...at, "description"], { max: 200, label: "description" });
    const argumentHint = text(command.argumentHint, [...at, "argumentHint"], { max: 60, label: "argumentHint" });
    if (command.file === undefined) error([...at, "file"], "file is required.");
    const file = command.file === undefined ? undefined
      : resolvePath(command.file, [...at, "file"], { kind: "file", maxBytes: LIMITS.commandBytes, extensions: [".md"] });
    let body;
    if (file) {
      try {
        body = new TextDecoder("utf-8", { fatal: true }).decode(fs.readFileSync(file)).replace(/^﻿/, "").replace(/\r\n/g, "\n").trim();
        if (!body) error([...at, "file"], "The command file is empty.");
      } catch { error([...at, "file"], "The command file must be UTF-8 Markdown."); }
    }
    if (valid && unique(commandIds, command.id, [...at, "id"], "command id") && title && body) {
      result.commands.push({ id: command.id, title, ...(description ? { description } : {}), ...(argumentHint ? { argumentHint } : {}), body, file });
      result.inventory.push({ kind: "command", id: command.id, label: title, path: relativeOf(file), body });
    }
  });

  // Skills and prompt templates are agent instructions. A folder of Markdown only is declarative; a folder
  // that ships anything else (scripts, binaries) is treated as executable and needs the disclosure.
  result.executableSkills = [];
  for (const name of ["skills", "promptTemplates"]) {
    section(name).forEach((folderPath, index) => {
      const at = ["contributes", name, index];
      const resolved = resolvePath(folderPath, at, { kind: "directory" });
      if (!resolved) return;
      const scan = scanTree(resolved);
      const markdown = scan.files.filter((file) => path.extname(file.path).toLowerCase() === ".md");
      const other = scan.files.filter((file) => path.extname(file.path).toLowerCase() !== ".md");
      if (name === "skills" && !markdown.some((file) => path.basename(file.path) === "SKILL.md")) warning(at, "No SKILL.md found in this folder.");
      let refused = false;
      for (const file of markdown) {
        let body;
        try {
          body = new TextDecoder("utf-8", { fatal: true }).decode(fs.readFileSync(path.join(resolved, ...file.path.split("/")))).replace(/^﻿/, "");
        } catch { refused = true; error(at, `"${file.path}" must be UTF-8 Markdown.`); continue; }
        // Pi lets a skill pre-approve tools; a plugin skill may never widen what the agent is allowed to do.
        if (name === "skills" && path.basename(file.path) === "SKILL.md" && /^allowed-tools\s*:/m.test(frontmatterOf(body))) {
          refused = true;
          error(at, `"${file.path}" declares allowed-tools; plugin skills cannot pre-approve tools or change permissions.`);
          continue;
        }
        const relative = relativeOf(path.join(resolved, ...file.path.split("/")));
        if (result.inventory.filter((item) => item.body).length < 64) {
          result.inventory.push({ kind: name === "skills" ? "skill" : "promptTemplate", id: relative, label: relative, path: relative,
            body: body.length > LIMITS.commandBytes ? body.slice(0, LIMITS.commandBytes) + "\n…" : body });
        }
      }
      if (refused) return;
      if (other.length) {
        result.executableSkills.push({ folder: resolved, kind: name, files: other.map((file) => relativeOf(path.join(resolved, ...file.path.split("/")))) });
        result.inventory.push({ kind: "executableFiles", id: relativeOf(resolved), label: `${other.length} non-Markdown file(s)`, path: relativeOf(resolved),
          files: other.slice(0, 50).map((file) => relativeOf(path.join(resolved, ...file.path.split("/")))) });
      }
      result[name].push(resolved);
      if (!markdown.length) result.inventory.push({ kind: name === "skills" ? "skill" : "promptTemplate", id: relativeOf(resolved), label: relativeOf(resolved), path: relativeOf(resolved) });
    });
  }

  const keys = new Set();
  section("keybindings").forEach((binding, index) => {
    const at = ["contributes", "keybindings", index];
    if (!isRecord(binding)) return error(at, "A keybinding must be an object.");
    strictKeys(binding, KEYS.keybinding, at);
    const commandId = typeof binding.command === "string" ? binding.command : "";
    if (!commandIds.has(commandId)) error([...at, "command"], "command must name one of this plugin's commands.");
    const key = normalizeKey(binding.key);
    if (!key) error([...at, "key"], 'key must be a chord with Ctrl or Alt, such as "ctrl+alt+r" (or a function key).');
    else if (PROTECTED_KEYS.has(key)) error([...at, "key"], `"${key}" is a protected key and cannot be bound by a plugin.`);
    // Ctrl+Alt is AltGr on many layouts (Polish, German, …): such a chord also fires while typing characters.
    else if (key.startsWith("ctrl+alt+")) warning([...at, "key"], `"${key}" uses Ctrl+Alt, which is AltGr on many keyboard layouts; prefer Ctrl+Shift.`);
    if (commandIds.has(commandId) && key && !PROTECTED_KEYS.has(key) && unique(keys, key, [...at, "key"], "key")) {
      result.keybindings.push({ command: commandId, key });
      result.inventory.push({ kind: "keybinding", id: key, label: key, key, command: commandId, path: `${MANIFEST}#/contributes/keybindings/${index}` });
    }
  });

  const settingKeys = new Set();
  section("settings").forEach((setting, index) => {
    const at = ["contributes", "settings", index];
    if (!isRecord(setting)) return error(at, "A setting must be an object.");
    strictKeys(setting, KEYS.setting, at);
    const valid = typeof setting.key === "string" && SETTING_KEY.test(setting.key);
    if (!valid) error([...at, "key"], "key must match ^[a-zA-Z][a-zA-Z0-9_-]{0,47}$.");
    const title = localized(setting.title, [...at, "title"], { required: true, max: 80, label: "title" });
    const description = localized(setting.description, [...at, "description"], { max: 200, label: "description" });
    const type = setting.type;
    if (!["string", "number", "boolean", "enum"].includes(type)) error([...at, "type"], 'type must be "string", "number", "boolean" or "enum".');
    let options;
    if (type === "enum") {
      options = Array.isArray(setting.enum) && setting.enum.length && setting.enum.length <= 32 &&
        setting.enum.every((item) => typeof item === "string" && item && item.length <= 60) && new Set(setting.enum).size === setting.enum.length
        ? setting.enum : undefined;
      if (!options) error([...at, "enum"], "enum must list 1–32 distinct strings.");
    } else if (setting.enum !== undefined) error([...at, "enum"], 'enum is only allowed with type "enum".');
    const fits = settingValueFits({ type, enum: options }, setting.default);
    if (!fits) error([...at, "default"], "default must match the setting's type.");
    const sensitive = setting.sensitive === true;
    if (setting.sensitive !== undefined && typeof setting.sensitive !== "boolean") error([...at, "sensitive"], "sensitive must be true or false.");
    if (sensitive && type !== "string") error([...at, "sensitive"], 'Only "string" settings can be sensitive.');
    if (sensitive && setting.default !== "") error([...at, "default"], "A sensitive setting's default must be empty.");
    if (valid && unique(settingKeys, setting.key, [...at, "key"], "setting key") && title && fits && (!sensitive || (type === "string" && setting.default === ""))) {
      result.settings.push({ key: setting.key, type, title, ...(description ? { description } : {}), default: setting.default, ...(options ? { enum: options } : {}),
        ...(sensitive ? { sensitive: true } : {}) });
      result.inventory.push({ kind: "setting", id: setting.key, label: title, path: `${MANIFEST}#/contributes/settings/${index}` });
    }
  });

  const extensionIds = new Set();
  section("extensions").forEach((extension, index) => {
    const at = ["contributes", "extensions", index];
    if (!isRecord(extension)) return error(at, "An extension must be an object.");
    strictKeys(extension, KEYS.extension, at);
    const valid = typeof extension.id === "string" && LOCAL_ID.test(extension.id);
    if (!valid) error([...at, "id"], "Extension id must match ^[a-z0-9][a-z0-9-]{0,47}$.");
    if (extension.entry === undefined) error([...at, "entry"], "entry is required.");
    const entry = extension.entry === undefined ? undefined
      : resolvePath(extension.entry, [...at, "entry"], { kind: "file", maxBytes: LIMITS.entryBytes, extensions: [".ts", ".js", ".mjs", ".cjs"] });
    const tools = list(extension.tools, [...at, "tools"], 16);
    const goodTools = tools.filter((tool, toolIndex) => {
      const ok = typeof tool === "string" && TOOL_NAME.test(tool);
      if (!ok) error([...at, "tools", toolIndex], "Tool names must match ^[a-zA-Z][a-zA-Z0-9_]{0,63}$.");
      return ok;
    });
    if (valid && unique(extensionIds, extension.id, [...at, "id"], "extension id") && entry) {
      result.extensions.push({ id: extension.id, entry, tools: [...new Set(goodTools)] });
      result.inventory.push({ kind: "extension", id: extension.id, label: extension.id, path: relativeOf(entry) });
    }
  });

  const serverIds = new Set();
  section("mcpServers").forEach((server, index) => {
    const at = ["contributes", "mcpServers", index];
    if (!isRecord(server)) return error(at, "An MCP server must be an object.");
    strictKeys(server, KEYS.mcpServer, at);
    const valid = typeof server.id === "string" && LOCAL_ID.test(server.id);
    if (!valid) error([...at, "id"], "Server id must match ^[a-z0-9][a-z0-9-]{0,47}$.");
    const command = text(server.command, [...at, "command"], { required: true, max: 260, label: "command" });
    if (command && /[\r\n]/.test(command)) error([...at, "command"], "command must be one line.");
    const args = list(server.args, [...at, "args"], 64);
    const goodArgs = args.every((arg, argIndex) => {
      const ok = typeof arg === "string" && arg.length <= 4096 && !arg.includes("\0");
      if (!ok) error([...at, "args", argIndex], "Arguments must be strings.");
      return ok;
    });
    const env = server.env ?? {};
    let goodEnv = isRecord(env) && Object.keys(env).length <= 32;
    if (!goodEnv) error([...at, "env"], "env must be an object of at most 32 strings.");
    else for (const [name, value] of Object.entries(env)) {
      if (!ENV_NAME.test(name) || typeof value !== "string" || value.length > 4096) {
        goodEnv = false;
        error([...at, "env", name], "env names must be identifiers and values strings.");
        continue;
      }
      // Values may name this plugin's settings as ${setting:key}; nothing else from the host environment.
      for (const match of value.matchAll(/\$\{([^}]*)\}/g)) {
        const reference = /^setting:([a-zA-Z][a-zA-Z0-9_-]{0,47})$/.exec(match[1]);
        if (!reference || !settingKeys.has(reference[1])) {
          goodEnv = false;
          error([...at, "env", name], `"${match[0]}" must be \${setting:<key>} naming one of this plugin's settings.`);
        }
      }
    }
    if (valid && unique(serverIds, server.id, [...at, "id"], "server id") && command && goodArgs && goodEnv) {
      result.mcpServers.push({ id: server.id, command, args, env });
      result.inventory.push({ kind: "mcp", id: server.id, label: [command, ...args].join(" "), path: `${MANIFEST}#/contributes/mcpServers/${index}` });
    }
  });

  const executableDeclared = isRecord(contributes) && ((Array.isArray(contributes.extensions) && contributes.extensions.length > 0) ||
    (Array.isArray(contributes.mcpServers) && contributes.mcpServers.length > 0) || result.executableSkills.length > 0);
  result.executable = executableDeclared;
  if (executableDeclared && !result.capabilities.length) {
    error(["capabilities"], result.executableSkills.length && !contributes.extensions?.length && !contributes.mcpServers?.length
      ? "Skill or prompt folders with non-Markdown files are executable: declare capabilities (for example exec.process)."
      : "Plugins with extensions or MCP servers must declare capabilities.");
  }
  if (isRecord(contributes) && Array.isArray(contributes.mcpServers) && contributes.mcpServers.length && !result.capabilities.includes("mcp.stdio")) {
    error(["capabilities"], 'MCP servers start a local process: declare "mcp.stdio".');
  }
  if (!executableDeclared && result.capabilities.length) warning(["capabilities"], "Capabilities are only used by extensions and MCP servers.");

  // Plugins are plain folders: no links, junctions, device names or case-colliding names anywhere.
  const scan = scanTree(root);
  if (scan.escapes.length) error([], `The plugin folder contains entries plugins may not have (links leave the plugin folder): ${scan.escapes.slice(0, 3).join(", ")}.`);
  if (scan.overflow) error([], `The plugin folder is too large (${scan.overflow}).`);
  return result;
}

/** The YAML front matter of a Markdown file ("" when there is none). */
function frontmatterOf(body) {
  const match = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(body);
  return match ? match[1] : "";
}

function hasSkill(folder) {
  try {
    if (fs.statSync(path.join(folder, "SKILL.md"), { throwIfNoEntry: false })?.isFile()) return true;
    return fs.readdirSync(folder, { withFileTypes: true }).some((entry) => entry.isDirectory() &&
      fs.statSync(path.join(folder, entry.name, "SKILL.md"), { throwIfNoEntry: false })?.isFile());
  } catch { return false; }
}

function httpsUrl(value) {
  if (typeof value !== "string" || value.length > 300) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch { return false; }
}

function settingValueFits(setting, value) {
  if (setting.type === "string") return typeof value === "string" && value.length <= 2000;
  if (setting.type === "number") return typeof value === "number" && Number.isFinite(value);
  if (setting.type === "boolean") return typeof value === "boolean";
  if (setting.type === "enum") return typeof value === "string" && Boolean(setting.enum?.includes(value));
  return false;
}

module.exports = {
  MANIFEST, PLUGIN_ID, RESERVED_PREFIX, LIMITS, THEME_TOKENS, sha256, safeColour, normalizeKey, validCapability, settingValueFits,
  scanTree, treeDigest, validateManifest, within, themeContrastProblems, unsafeName, frontmatterOf, PROTECTED_KEYS, STATUS_TOKENS,
};
