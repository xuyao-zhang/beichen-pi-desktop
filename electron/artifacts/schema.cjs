"use strict";

const { inspectWorkspacePath, pathKey, relativePath } = require("../workspace/workspace-paths.cjs");

const ID = /^[a-z\d][a-z\d._-]{0,127}$/i;
const KINDS = new Set(["plan", "architecture", "interactive", "verification", "canvas"]);
const PROTECTED = new Set([".git", ".codex", ".claude", ".gemini", ".pi", "node_modules", "vendor"]);
const DATA_IMAGE_URL = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]{1,700000}$/;
const MCP_UI_URI = /^ui:\/\/[a-zA-Z0-9][a-zA-Z0-9._~:/?#[\]@!$&'()*+,;=%-]{0,511}$/;
const SAFE_VERIFICATION_URL = /^(?:https?:\/\/[^\s<>"{}|\\^`]{1,2048}|file:\/\/\/[^\s<>"{}|\\^`]{1,2048}|\/[^\s<>"{}|\\^`]{0,1024})$/i;

function invalid(field) { throw new Error(`Invalid artifact ${field}`); }

function object(value, fields, field) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some((key) => !fields.includes(key))) invalid(field);
  return value;
}

function identifier(value, field) {
  if (typeof value !== "string" || !ID.test(value)) invalid(field);
  return value;
}

function text(value, limit, field) {
  if (typeof value !== "string" || !value.trim() || Buffer.byteLength(value, "utf8") > limit || value.includes("\0")) invalid(field);
  return value;
}

function optionalText(value, limit, field) { return value === undefined ? undefined : text(value, limit, field); }

function allowEmptyText(value, limit, field) {
  if (typeof value !== "string" || Buffer.byteLength(value, "utf8") > limit || value.includes("\0")) invalid(field);
  return value;
}

function array(value, min, max, field) {
  if (!Array.isArray(value) || value.length < min || value.length > max) invalid(field);
  return value;
}

function integer(value, min, max, field) {
  if (!Number.isSafeInteger(value) || value < min || value > max) invalid(field);
  return value;
}

function unique(items, key, field) {
  const entries = new Map(items.map((item) => [key(item), item]));
  if (entries.size !== items.length) invalid(`${field} IDs`);
  return entries;
}

function source(value) {
  object(value, ["path", "line", "endLine"], "source reference");
  const file = relativePath(text(value.path, 1_024, "source path"));
  if (file.split("/").some((part) => PROTECTED.has(part.toLowerCase()))) invalid("protected source path");
  const line = value.line === undefined ? undefined : integer(value.line, 1, 10_000_000, "source line");
  if (value.endLine !== undefined && line === undefined) invalid("source range");
  const endLine = value.endLine === undefined ? undefined : integer(value.endLine, line, 10_000_000, "source end line");
  return { path: file, line, endLine };
}

function plan(value) {
  object(value, ["overview", "sections"], "plan");
  const sections = array(value.sections, 1, 80, "plan sections").map((item) => {
    object(item, ["id", "title", "body", "dependsOn", "files", "verification", "commands"], "plan section");
    // r3-missions: commands are the exact project-root command prefixes that verify the section;
    // adopting the plan freezes them as the Executor's reviewed allowlist.
    const commands = [...new Set(array(item.commands ?? [], 0, 20, "section commands").map((value) => text(value, 200, "section command").trim()))];
    if (commands.some((value) => !value || /[\r\n\0]/.test(value))) throw new Error("Invalid section command");
    return { id: identifier(item.id, "section ID"), title: text(item.title, 512, "section title"), body: text(item.body, 24_576, "section body"),
      dependsOn: array(item.dependsOn ?? [], 0, 80, "section dependencies").map((id) => identifier(id, "dependency ID")),
      files: array(item.files ?? [], 0, 50, "section files").map(source),
      verification: array(item.verification ?? [], 0, 30, "section checks").map((item) => text(item, 2_048, "section check")),
      ...(commands.length ? { commands } : {}) };
  });
  const byId = unique(sections, (item) => item.id, "section");
  const checked = new Set(), pending = new Set();
  function check(id) {
    if (pending.has(id) || !byId.has(id)) invalid("plan dependencies");
    if (checked.has(id)) return;
    pending.add(id);
    for (const parent of byId.get(id).dependsOn) check(parent);
    pending.delete(id);
    checked.add(id);
  }
  for (const id of byId.keys()) check(id);
  return { overview: text(value.overview, 16_384, "plan overview"), sections };
}

function architecture(value) {
  object(value, ["overview", "nodes", "edges", "mermaid"], "architecture");
  const nodes = array(value.nodes, 1, 120, "graph nodes").map((item) => {
    object(item, ["id", "label", "description", "source", "group"], "graph node");
    return {
      id: identifier(item.id, "node ID"),
      label: text(item.label, 512, "node label"),
      description: optionalText(item.description, 4_096, "node description"),
      source: item.source === undefined ? undefined : source(item.source),
      ...(item.group !== undefined ? { group: text(item.group, 240, "node group") } : {}),
    };
  });
  const ids = unique(nodes, (item) => item.id, "node");
  const edges = array(value.edges, 0, 320, "graph edges").map((item) => {
    object(item, ["from", "to", "label"], "graph edge");
    if (!ids.has(item.from) || !ids.has(item.to)) invalid("graph edge endpoint");
    return { from: item.from, to: item.to, label: optionalText(item.label, 512, "edge label") };
  });
  unique(edges, ({ from, to, label }) => JSON.stringify([from, to, label]), "edge");
  const mermaid = optionalText(value.mermaid, 32_768, "mermaid diagram");
  return {
    overview: text(value.overview, 16_384, "architecture overview"),
    nodes,
    edges,
    ...(mermaid !== undefined ? { mermaid } : {}),
  };
}

function primitive(value, type, field) {
  if (typeof value !== type || (type === "number" && (!Number.isFinite(value) || Math.abs(value) > 1e12))
    || (type === "string" && (value.includes("\0") || Buffer.byteLength(value, "utf8") > 2_048))) invalid(field);
  return value;
}

function selectedValue(control, value) {
  if (control.kind === "toggle") return primitive(value, "boolean", "toggle value");
  if (control.kind === "select") {
    if (!control.options.includes(value)) invalid("select value");
    return value;
  }
  if (control.kind === "search") {
    return allowEmptyText(value, 240, "search value");
  }
  if (typeof value !== "number" || !Number.isFinite(value) || value < control.min || value > control.max) invalid("slider value");
  return value;
}

function validateViewFilter(raw, controlMap, columns) {
  object(raw, ["controlId", "columnId", "op"], "filter");
  const control = controlMap.get(raw.controlId);
  const column = columns.get(raw.columnId);
  const types = { toggle: "boolean", slider: "number", select: "string", search: "string" };
  if (!control || !column || types[control.kind] !== column.type
    || !["eq", "lte", "gte", "contains"].includes(raw.op)
    || ((raw.op === "lte" || raw.op === "gte") && column.type !== "number")
    || (raw.op === "contains" && column.type !== "string")) {
    invalid("filter binding");
  }
  return { controlId: control.id, columnId: column.id, op: raw.op };
}

function interactive(value) {
  object(value, ["controls", "datasets", "views"], "interactive structure");
  const controls = array(value.controls ?? [], 0, 24, "controls").map((item) => {
    if (!["toggle", "select", "slider", "search"].includes(item?.kind)) invalid("control kind");
    const extra = item.kind === "slider"
      ? ["min", "max", "step"]
      : item.kind === "select"
        ? ["options"]
        : item.kind === "search"
          ? ["placeholder"]
          : [];
    object(item, ["id", "label", "kind", "initial", ...extra], "control");
    const control = { id: identifier(item.id, "control ID"), label: text(item.label, 240, "control label"), kind: item.kind };
    if (item.kind === "slider") {
      control.min = primitive(item.min, "number", "slider minimum");
      control.max = primitive(item.max, "number", "slider maximum");
      control.step = primitive(item.step, "number", "slider step");
      if (control.min >= control.max || control.step <= 0 || control.step > control.max - control.min) invalid("slider bounds");
    }
    if (item.kind === "select") {
      control.options = array(item.options, 1, 50, "select options").map((option) => text(option, 240, "option"));
      unique(control.options, (option) => option, "option");
    }
    if (item.kind === "search" && item.placeholder !== undefined) {
      control.placeholder = text(item.placeholder, 240, "search placeholder");
    }
    return { ...control, initial: selectedValue(control, item.initial) };
  });
  const controlMap = unique(controls, (item) => item.id, "control");
  const datasets = array(value.datasets, 1, 8, "datasets").map((item) => {
    object(item, ["id", "columns", "rows"], "dataset");
    const columns = array(item.columns, 1, 16, "columns").map((column) => {
      object(column, ["id", "label", "type"], "column");
      if (!["string", "number", "boolean"].includes(column.type)) invalid("column type");
      return { id: identifier(column.id, "column ID"), label: text(column.label, 240, "column label"), type: column.type };
    });
    unique(columns, (column) => column.id, "column");
    const rows = array(item.rows, 0, 300, "data rows").map((row) => array(row, columns.length, columns.length, "row")
      .map((cell, index) => primitive(cell, columns[index].type, "cell")));
    return { id: identifier(item.id, "dataset ID"), columns, rows };
  });
  const datasetMap = unique(datasets, (item) => item.id, "dataset");
  const views = array(value.views, 1, 14, "views").map((item) => {
    object(item, [
      "id", "title", "kind", "datasetId", "filter", "filters",
      "valueColumn", "labelColumn", "xColumn", "yColumn", "seriesColumn",
      "aggregate", "sortable", "filterable", "defaultSort",
    ], "view");
    if (!["table", "bar", "line", "area", "scatter", "metric"].includes(item.kind) || !datasetMap.has(item.datasetId)) {
      invalid("view kind or dataset");
    }
    const columns = new Map(datasetMap.get(item.datasetId).columns.map((column) => [column.id, column]));
    const filter = item.filter !== undefined ? validateViewFilter(item.filter, controlMap, columns) : undefined;
    const filters = item.filters !== undefined
      ? array(item.filters, 1, 8, "compound filters").map((entry) => validateViewFilter(entry, controlMap, columns))
      : undefined;
    const valueColumn = item.valueColumn === undefined ? undefined : columns.get(item.valueColumn);
    const labelColumn = item.labelColumn === undefined ? undefined : columns.get(item.labelColumn);
    const xColumn = item.xColumn === undefined ? undefined : columns.get(item.xColumn);
    const yColumn = item.yColumn === undefined ? undefined : columns.get(item.yColumn);
    const seriesColumn = item.seriesColumn === undefined ? undefined : columns.get(item.seriesColumn);
    let defaultSort;
    if (item.kind === "bar") {
      if (valueColumn?.type !== "number" || labelColumn?.type !== "string" || item.aggregate !== undefined
        || item.xColumn !== undefined || item.yColumn !== undefined || item.seriesColumn !== undefined
        || item.sortable !== undefined || item.filterable !== undefined || item.defaultSort !== undefined) {
        invalid("bar binding");
      }
    } else if (item.kind === "line" || item.kind === "area") {
      if (valueColumn?.type !== "number" || (labelColumn?.type !== "string" && labelColumn?.type !== "number")
        || (item.seriesColumn !== undefined && seriesColumn?.type !== "string")
        || item.aggregate !== undefined || item.xColumn !== undefined || item.yColumn !== undefined
        || item.sortable !== undefined || item.filterable !== undefined || item.defaultSort !== undefined) {
        invalid(`${item.kind} binding`);
      }
    } else if (item.kind === "scatter") {
      if (xColumn?.type !== "number" || yColumn?.type !== "number"
        || (item.labelColumn !== undefined && labelColumn?.type !== "string")
        || (item.seriesColumn !== undefined && seriesColumn?.type !== "string")
        || item.valueColumn !== undefined || item.aggregate !== undefined
        || item.sortable !== undefined || item.filterable !== undefined || item.defaultSort !== undefined) {
        invalid("scatter binding");
      }
    } else if (item.kind === "metric") {
      if (!["count", "sum", "mean"].includes(item.aggregate) || item.labelColumn !== undefined
        || item.xColumn !== undefined || item.yColumn !== undefined || item.seriesColumn !== undefined
        || item.sortable !== undefined || item.filterable !== undefined || item.defaultSort !== undefined
        || (item.aggregate === "count" ? item.valueColumn !== undefined : valueColumn?.type !== "number")) {
        invalid("metric binding");
      }
    } else {
      if (item.valueColumn !== undefined || item.labelColumn !== undefined || item.aggregate !== undefined
        || item.xColumn !== undefined || item.yColumn !== undefined || item.seriesColumn !== undefined) {
        invalid("table binding");
      }
      if (item.sortable !== undefined && typeof item.sortable !== "boolean") invalid("table sortable");
      if (item.filterable !== undefined && typeof item.filterable !== "boolean") invalid("table filterable");
      if (item.defaultSort !== undefined) {
        object(item.defaultSort, ["columnId", "direction"], "table defaultSort");
        if (!columns.has(item.defaultSort.columnId) || !["asc", "desc"].includes(item.defaultSort.direction)) {
          invalid("table defaultSort");
        }
        defaultSort = { columnId: item.defaultSort.columnId, direction: item.defaultSort.direction };
      }
    }
    return {
      id: identifier(item.id, "view ID"),
      title: text(item.title, 512, "view title"),
      kind: item.kind,
      datasetId: item.datasetId,
      ...(filter !== undefined ? { filter } : {}),
      ...(filters !== undefined ? { filters } : {}),
      ...(item.valueColumn !== undefined ? { valueColumn: item.valueColumn } : {}),
      ...(item.labelColumn !== undefined ? { labelColumn: item.labelColumn } : {}),
      ...(item.xColumn !== undefined ? { xColumn: item.xColumn } : {}),
      ...(item.yColumn !== undefined ? { yColumn: item.yColumn } : {}),
      ...(item.seriesColumn !== undefined ? { seriesColumn: item.seriesColumn } : {}),
      ...(item.aggregate !== undefined ? { aggregate: item.aggregate } : {}),
      ...(item.sortable !== undefined ? { sortable: item.sortable } : {}),
      ...(item.filterable !== undefined ? { filterable: item.filterable } : {}),
      ...(defaultSort !== undefined ? { defaultSort } : {}),
    };
  });
  unique(views, (item) => item.id, "view");
  return { controls, datasets, views };
}

function matchesFilter(row, data, controls, clause) {
  const position = data.columns.findIndex((column) => column.id === clause.columnId);
  const threshold = controls[clause.controlId];
  const cell = row[position];
  if (clause.op === "contains") {
    const query = String(threshold ?? "").trim().toLowerCase();
    return !query || String(cell).toLowerCase().includes(query);
  }
  if (clause.op === "eq") return cell === threshold;
  if (clause.op === "lte") return cell <= threshold;
  return cell >= threshold;
}

function evaluateInteractive(content, input = {}) {
  object(input, content.controls.map(({ id }) => id), "control values");
  const controls = Object.fromEntries(content.controls.map((control) => [control.id, selectedValue(control, Object.hasOwn(input, control.id) ? input[control.id] : control.initial)]));
  const datasets = new Map(content.datasets.map((data) => [data.id, data]));
  const views = content.views.map((view) => {
    const data = datasets.get(view.datasetId);
    const index = (id) => data.columns.findIndex((column) => column.id === id);
    let rows = data.rows;
    const clauses = [
      ...(view.filter ? [view.filter] : []),
      ...(Array.isArray(view.filters) ? view.filters : []),
    ];
    for (const clause of clauses) {
      rows = rows.filter((row) => matchesFilter(row, data, controls, clause));
    }
    const header = { id: view.id, title: view.title, kind: view.kind };
    if (view.kind === "metric") {
      const offset = index(view.valueColumn);
      const sum = view.aggregate === "count" ? rows.length : rows.reduce((total, row) => total + row[offset], 0);
      return { ...header, value: view.aggregate === "mean" ? (rows.length ? sum / rows.length : null) : sum };
    }
    if (view.kind === "bar") {
      return { ...header, points: rows.map((row) => ({ label: row[index(view.labelColumn)], value: row[index(view.valueColumn)] })) };
    }
    if (view.kind === "line" || view.kind === "area") {
      const labelOffset = index(view.labelColumn);
      const valueOffset = index(view.valueColumn);
      const seriesOffset = view.seriesColumn ? index(view.seriesColumn) : -1;
      return {
        ...header,
        points: rows.map((row) => ({
          label: String(row[labelOffset]),
          value: row[valueOffset],
          ...(seriesOffset >= 0 ? { series: String(row[seriesOffset]) } : {}),
        })),
      };
    }
    if (view.kind === "scatter") {
      const xOffset = index(view.xColumn);
      const yOffset = index(view.yColumn);
      const labelOffset = view.labelColumn ? index(view.labelColumn) : -1;
      const seriesOffset = view.seriesColumn ? index(view.seriesColumn) : -1;
      return {
        ...header,
        points: rows.map((row) => ({
          x: row[xOffset],
          y: row[yOffset],
          ...(labelOffset >= 0 ? { label: String(row[labelOffset]) } : {}),
          ...(seriesOffset >= 0 ? { series: String(row[seriesOffset]) } : {}),
        })),
      };
    }
    return {
      ...header,
      columns: data.columns,
      rows,
      ...(view.sortable !== undefined ? { sortable: view.sortable } : {}),
      ...(view.filterable !== undefined ? { filterable: view.filterable } : {}),
      ...(view.defaultSort !== undefined ? { defaultSort: view.defaultSort } : {}),
    };
  });
  return { controls, views };
}

function verificationUrl(value, field) {
  if (value === undefined) return undefined;
  const raw = text(value, 2_048, field).trim();
  if (!SAFE_VERIFICATION_URL.test(raw)) invalid(field);
  return raw;
}

function verificationDataUrl(value, field) {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !DATA_IMAGE_URL.test(value)) invalid(field);
  return value;
}

function verification(value) {
  object(value, ["overview", "checks", "recordingIds", "url", "domSummary", "steps"], "verification report");
  const checks = array(value.checks, 1, 100, "verification checks").map((item) => {
    object(item, ["id", "label", "state", "evidence", "source", "toolCallId"], "verification check");
    if (!["passed", "failed", "skipped"].includes(item.state)) invalid("check state");
    // A check may cite the tool call that proves it; the host binds the
    // citation to its own record of that call before counting the check.
    if (item.toolCallId !== undefined && (typeof item.toolCallId !== "string" || !/^[\w.:-]{1,128}$/.test(item.toolCallId))) invalid("check tool call ID");
    return { id: identifier(item.id, "check ID"), label: text(item.label, 512, "check label"), state: item.state,
      evidence: optionalText(item.evidence, 8_192, "check evidence"), source: item.source === undefined ? undefined : source(item.source),
      ...(item.toolCallId ? { toolCallId: item.toolCallId } : {}) };
  });
  unique(checks, (item) => item.id, "check");
  const recordingIds = array(value.recordingIds ?? [], 0, 20, "recordings").map((value) => identifier(value, "recording ID"));
  unique(recordingIds, (id) => id, "recording");
  const url = verificationUrl(value.url, "verification URL");
  const domSummary = optionalText(value.domSummary, 24_576, "verification DOM summary");
  let steps;
  if (value.steps !== undefined) {
    steps = array(value.steps, 1, 24, "verification steps").map((step) => {
      object(step, ["id", "title", "timestamp", "status", "url", "domSummary", "screenshotDataUrl", "screenshotPath", "assertions"], "verification step");
      if (!["passed", "failed", "skipped"].includes(step.status)) invalid("verification step status");
      const timestamp = integer(step.timestamp, 0, Number.MAX_SAFE_INTEGER, "verification step timestamp");
      const stepUrl = verificationUrl(step.url, "verification step URL");
      const stepDom = optionalText(step.domSummary, 24_576, "verification step DOM summary");
      const screenshotDataUrl = verificationDataUrl(step.screenshotDataUrl, "verification step screenshot");
      let screenshotPath;
      if (step.screenshotPath !== undefined) {
        screenshotPath = relativePath(text(step.screenshotPath, 1_024, "verification screenshot path"));
        if (screenshotPath.split("/").some((part) => PROTECTED.has(part.toLowerCase()))) invalid("protected screenshot path");
      }
      let assertions;
      if (step.assertions !== undefined) {
        assertions = array(step.assertions, 0, 60, "verification step assertions").map((entry) => {
          object(entry, ["name", "passed", "detail"], "verification assertion");
          if (typeof entry.passed !== "boolean") invalid("verification assertion status");
          return {
            name: text(entry.name, 512, "verification assertion name"),
            passed: entry.passed,
            ...(entry.detail !== undefined ? { detail: text(entry.detail, 4_096, "verification assertion detail") } : {}),
          };
        });
      }
      return {
        id: identifier(step.id, "verification step ID"),
        title: text(step.title, 512, "verification step title"),
        timestamp,
        status: step.status,
        ...(stepUrl !== undefined ? { url: stepUrl } : {}),
        ...(stepDom !== undefined ? { domSummary: stepDom } : {}),
        ...(screenshotDataUrl !== undefined ? { screenshotDataUrl } : {}),
        ...(screenshotPath !== undefined ? { screenshotPath } : {}),
        ...(assertions !== undefined ? { assertions } : {}),
      };
    });
    unique(steps, (step) => step.id, "verification step");
  }
  return {
    overview: text(value.overview, 16_384, "verification overview"),
    checks,
    recordingIds,
    ...(url !== undefined ? { url } : {}),
    ...(domSummary !== undefined ? { domSummary } : {}),
    ...(steps !== undefined ? { steps } : {}),
  };
}

function canvas(value) {
  object(value, ["overview", "html", "mcpUi", "height", "allowedActions"], "canvas");
  const overview = optionalText(value.overview, 8_192, "canvas overview");
  const html = optionalText(value.html, 256 * 1024, "canvas html");
  let mcpUi;
  if (value.mcpUi !== undefined) {
    object(value.mcpUi, ["serverId", "uri"], "canvas mcpUi");
    const serverId = identifier(value.mcpUi.serverId, "canvas MCP server ID");
    const uri = text(value.mcpUi.uri, 512, "canvas MCP UI URI").trim();
    if (!MCP_UI_URI.test(uri) || uri.includes("..")) invalid("canvas MCP UI URI");
    mcpUi = { serverId, uri };
  }
  if (!html && !mcpUi) invalid("canvas content");
  const height = value.height === undefined ? undefined : integer(value.height, 200, 900, "canvas height");
  let allowedActions;
  if (value.allowedActions !== undefined) {
    allowedActions = array(value.allowedActions, 0, 32, "canvas allowedActions").map((item) => identifier(item, "canvas action ID"));
    unique(allowedActions, (item) => item, "canvas action");
  }
  return {
    ...(overview !== undefined ? { overview } : {}),
    ...(html !== undefined ? { html } : {}),
    ...(mcpUi !== undefined ? { mcpUi } : {}),
    ...(height !== undefined ? { height } : {}),
    ...(allowedActions !== undefined ? { allowedActions } : {}),
  };
}

async function validatePublication(scope, value, resolveRecording) {
  object(value, ["id", "baseRevision", "kind", "title", "content", "sourceRequestId"], "publication");
  if (!KINDS.has(value.kind)) invalid("kind");
  const id = value.id === undefined ? undefined : identifier(value.id, "ID");
  const baseRevision = id ? integer(value.baseRevision, 1, Number.MAX_SAFE_INTEGER, "base revision") : undefined;
  if (!id && value.baseRevision !== undefined) invalid("base revision for new artifact");
  const sourceRequestId = value.sourceRequestId === undefined ? undefined : identifier(value.sourceRequestId, "feedback request ID");
  const content = { plan, architecture, interactive, verification, canvas }[value.kind](value.content);
  const json = JSON.stringify(content);
  const maxBytes = value.kind === "verification" ? 2 * 1024 * 1024 : 512 * 1024;
  if (Buffer.byteLength(json, "utf8") > maxBytes) invalid("content size");
  const references = value.kind === "architecture" ? content.nodes.map((node) => node.source)
    : value.kind === "plan" ? content.sections.flatMap((section) => section.files)
      : value.kind === "verification" ? content.checks.map((check) => check.source)
        : [];
  for (const reference of references.filter(Boolean)) {
    const file = await inspectWorkspacePath(scope.root, reference.path);
    if (!file.info && value.kind !== "plan") invalid("unavailable source link");
  }
  if (value.kind === "verification" && Array.isArray(content.steps)) {
    for (const step of content.steps) {
      if (step.screenshotPath) {
        const file = await inspectWorkspacePath(scope.root, step.screenshotPath);
        if (!file.info) invalid("unavailable screenshot path");
      }
    }
  }
  for (const recordingId of content.recordingIds ?? []) {
    const proof = await resolveRecording?.(scope, recordingId);
    if (!proof || proof.id !== recordingId || proof.available !== true || typeof proof.root !== "string" || pathKey(proof.root) !== scope.key
      || proof.sessionId !== scope.sessionId || (proof.taskId ?? "") !== scope.taskId) invalid("unavailable browser recording");
  }
  return { id, baseRevision, kind: value.kind, title: text(value.title, 512, "title"), json, sourceRequestId };
}

module.exports = { object, identifier, text, integer, array, validatePublication, evaluateInteractive };
