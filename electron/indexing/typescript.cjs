"use strict";

const path = require("node:path");
const fs = require("node:fs");
const { pathKey, indexPath, MAX_SOURCE_BYTES } = require("./inventory.cjs");

const MAX_SYMBOLS_PER_FILE = 128;
const MAX_SEMANTIC_FILES = 5_000;
const MAX_SEMANTIC_BYTES = 48 * 1024 * 1024;
const CONFIG_FILES = /^(?:tsconfig(?:\.[a-z0-9_-]+)?\.json|jsconfig\.json|package\.json)$/i;
const TS_FILES = /\.(?:[cm]?tsx?|[cm]?jsx)$/i;
const JS_FILES = /\.[cm]?js$|\.jsx$/i;

function compiler() { return require("typescript"); }

function languageFor(filename) {
  if (JS_FILES.test(filename)) return "javascript";
  if (TS_FILES.test(filename)) return "typescript";
  return undefined;
}

function location(source, offset) {
  const point = source.getLineAndCharacterOfPosition(offset);
  return { line: point.line + 1, column: point.character + 1 };
}

function declarations(filename, content) {
  if (!content || !languageFor(filename)) return [];
  const ts = compiler();
  const source = ts.createSourceFile(filename, content, ts.ScriptTarget.Latest, true);
  const kinds = new Map([
    [ts.SyntaxKind.VariableDeclaration, "variable"], [ts.SyntaxKind.FunctionDeclaration, "function"],
    [ts.SyntaxKind.ClassDeclaration, "class"], [ts.SyntaxKind.InterfaceDeclaration, "interface"],
    [ts.SyntaxKind.TypeAliasDeclaration, "type"], [ts.SyntaxKind.EnumDeclaration, "enum"],
    [ts.SyntaxKind.MethodDeclaration, "method"], [ts.SyntaxKind.MethodSignature, "method"],
    [ts.SyntaxKind.PropertyDeclaration, "property"], [ts.SyntaxKind.PropertySignature, "property"],
    [ts.SyntaxKind.ModuleDeclaration, "namespace"], [ts.SyntaxKind.EnumMember, "enum_member"],
    [ts.SyntaxKind.BindingElement, "variable"],
  ]);
  const output = [];
  const stack = [source];
  while (stack.length && output.length < MAX_SYMBOLS_PER_FILE) {
    const node = stack.pop();
    const kind = kinds.get(node.kind);
    const name = node.name;
    if (kind && name && (ts.isIdentifier(name) || ts.isPrivateIdentifier(name) || ts.isStringLiteral(name)) &&
        name.text.length > 0 && name.text.length <= 240) {
      output.push({ name: name.text, kind, ...location(source, name.getStart(source)) });
    }
    ts.forEachChild(node, (child) => { stack.push(child); });
  }
  return output.sort((left, right) => left.line - right.line || left.column - right.column);
}

function absoluteKey(cwd, file) {
  const absolute = path.resolve(cwd, file);
  const relative = indexPath(path.relative(cwd, absolute));
  return relative ? pathKey(relative) : undefined;
}


function configFor(ts, root, files, target, readFile, directoryExists) {
  const available = new Set(files.map((file) => file.key));
  const hasFile = (file) => available.has(absoluteKey(root, file));
  const host = {
    useCaseSensitiveFileNames: process.platform !== "win32", fileExists: hasFile, readFile, directoryExists,
    readDirectory(directory) {
      const key = path.relative(root, directory);
      return files.filter((file) => !key || file.key.startsWith(pathKey(key.split(path.sep).join("/")) + "/"))
        .map((file) => path.join(root, file.path));
    },
  };
  let directory = path.dirname(target);
  let config;
  while (path.relative(root, directory) === "" || absoluteKey(root, directory)) {
    config = ["tsconfig.json", "jsconfig.json"].map((file) => path.join(directory, file)).find(hasFile);
    if (config || path.relative(root, directory) === "") break;
    directory = path.dirname(directory);
  }
  if (!config) return {};
  const parsed = ts.readConfigFile(config, readFile);
  if (parsed.error) return {};
  const { options } = ts.parseJsonConfigFileContent(parsed.config, host, directory, undefined, config);
  // The compiler sees only parent-verified in-memory source files and its
  // shipped standard libraries. Plugins and emit are never enabled.
  delete options.plugins;
  delete options.typeRoots;
  delete options.outDir;
  delete options.declarationDir;
  delete options.incremental;
  delete options.tsBuildInfoFile;
  return options;
}

function languageService(root, files, targetPath) {
  const ts = compiler();
  const script = files.filter(({ path: file }) => languageFor(file));
  if (script.length > MAX_SEMANTIC_FILES || script.reduce((bytes, item) => bytes + item.bytes, 0) > MAX_SEMANTIC_BYTES) {
    throw new Error("index_semantic_capacity");
  }
  const data = new Map(files.map((file) => [file.key, file]));
  const libDir = path.dirname(ts.getDefaultLibFilePath({ target: ts.ScriptTarget.ESNext }));
  const libPath = (filename) => {
    const absolute = path.resolve(root, filename);
    return path.dirname(absolute) === libDir && /^lib(?:[.-][a-z0-9_.-]+)?\.d\.ts$/i.test(path.basename(absolute)) ? absolute : undefined;
  };
  const readFile = (filename) => {
    const resource = libPath(filename);
    return resource ? fs.readFileSync(resource, "utf8") : data.get(absoluteKey(root, filename))?.content;
  };
  const fileExists = (filename) => {
    const resource = libPath(filename);
    return resource ? fs.existsSync(resource) : data.has(absoluteKey(root, filename));
  };
  const directories = new Set([pathKey("")]);
  for (const file of files) {
    let parent = path.posix.dirname(file.key);
    while (parent !== "." && !directories.has(parent)) {
      directories.add(parent);
      parent = path.posix.dirname(parent);
    }
  }
  const directoryExists = (directory) => path.relative(root, directory) === "" || directories.has(absoluteKey(root, directory)) || directory === libDir;
  const options = {
    target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext,
    ...configFor(ts, root, files, path.join(root, targetPath), readFile, directoryExists),
    allowJs: true, noEmit: true, types: [],
  };
  const host = {
    getCompilationSettings: () => options, getCurrentDirectory: () => root,
    getDefaultLibFileName: (value) => ts.getDefaultLibFilePath(value),
    getScriptFileNames: () => script.map((file) => path.join(root, file.path)),
    getScriptVersion: (filename) => data.get(absoluteKey(root, filename))?.stamp ?? "0",
    getScriptSnapshot(filename) {
      const content = readFile(filename);
      return typeof content === "string" ? ts.ScriptSnapshot.fromString(content) : undefined;
    },
    fileExists, readFile, directoryExists, useCaseSensitiveFileNames: () => process.platform !== "win32",
    getNewLine: () => "\n",
  };
  const service = ts.createLanguageService(host);
  return { service, host, data };
}

function positions(root, cache, { path: relative, line, column }, action) {
  const abs = path.join(root, relative);
  const program = cache.service.getProgram();
  const source = program?.getSourceFile(abs);
  if (!source || !languageFor(relative)) throw new Error("index_language_unavailable");
  const starts = source.getLineStarts();
  if (!Number.isInteger(line) || !Number.isInteger(column) || line < 1 || line > starts.length || column < 1 ||
      starts[line - 1] + column - 1 >= (starts[line] ?? source.text.length + 1)) throw new Error("index_location_invalid");
  const offset = starts[line - 1] + column - 1;
  const entries = action === "definitions"
    ? (cache.service.getDefinitionAtPosition(abs, offset) ?? []).map((entry) => ({ ...entry, isDefinition: true }))
    : (cache.service.findReferences(abs, offset) ?? []).flatMap((group) =>
        [{ ...group.definition, isDefinition: true }, ...group.references]);
  const results = new Map();
  for (const entry of entries) {
    const target = cache.data.get(absoluteKey(root, entry.fileName));
    if (!target || !languageFor(target.path)) continue;
    const targetSource = program.getSourceFile(entry.fileName);
    if (!targetSource) continue;
    const start = location(targetSource, entry.textSpan.start);
    const key = [target.path, start.line, start.column].join(":");
    const item = { path: target.path, ...start, length: entry.textSpan.length, kind: entry.isDefinition ? "definition" : "reference" };
    if (!results.has(key) || item.kind === "definition") results.set(key, item);
  }
  return [...results.values()].sort((left, right) => left.path.localeCompare(right.path) || left.line - right.line || left.column - right.column);
}

module.exports = { declarations, languageFor, CONFIG_FILES, MAX_SOURCE_BYTES, MAX_SEMANTIC_FILES, MAX_SEMANTIC_BYTES, languageService, positions };
