"use strict";

const { inspectWorkspacePath, pathKey, relativePath } = require("../workspace/workspace-paths.cjs");

const ID = /^[a-z\d][a-z\d._-]{0,127}$/i;
const KINDS = new Set(["plan", "architecture", "interactive", "verification"]);
const PROTECTED = new Set([".git", ".codex", ".claude", ".gemini", ".pi", "node_modules", "vendor"]);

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
  object(value, ["overview", "nodes", "edges"], "architecture");
  const nodes = array(value.nodes, 1, 120, "graph nodes").map((item) => {
    object(item, ["id", "label", "description", "source"], "graph node");
    return { id: identifier(item.id, "node ID"), label: text(item.label, 512, "node label"),
      description: optionalText(item.description, 4_096, "node description"), source: item.source === undefined ? undefined : source(item.source) };
  });
  const ids = unique(nodes, (item) => item.id, "node");
  const edges = array(value.edges, 0, 320, "graph edges").map((item) => {
    object(item, ["from", "to", "label"], "graph edge");
    if (!ids.has(item.from) || !ids.has(item.to)) invalid("graph edge endpoint");
    return { from: item.from, to: item.to, label: optionalText(item.label, 512, "edge label") };
  });
  unique(edges, ({ from, to, label }) => JSON.stringify([from, to, label]), "edge");
  return { overview: text(value.overview, 16_384, "architecture overview"), nodes, edges };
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
  if (typeof value !== "number" || !Number.isFinite(value) || value < control.min || value > control.max) invalid("slider value");
  return value;
}

function interactive(value) {
  object(value, ["controls", "datasets", "views"], "interactive structure");
  const controls = array(value.controls ?? [], 0, 24, "controls").map((item) => {
    if (!["toggle", "select", "slider"].includes(item?.kind)) invalid("control kind");
    const extra = item.kind === "slider" ? ["min", "max", "step"] : item.kind === "select" ? ["options"] : [];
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
    object(item, ["id", "title", "kind", "datasetId", "filter", "valueColumn", "labelColumn", "aggregate"], "view");
    if (!["table", "bar", "metric"].includes(item.kind) || !datasetMap.has(item.datasetId)) invalid("view kind or dataset");
    const columns = new Map(datasetMap.get(item.datasetId).columns.map((column) => [column.id, column]));
    let filter;
    if (item.filter !== undefined) {
      object(item.filter, ["controlId", "columnId", "op"], "filter");
      const control = controlMap.get(item.filter.controlId);
      const column = columns.get(item.filter.columnId);
      const types = { toggle: "boolean", slider: "number", select: "string" };
      if (!control || !column || types[control.kind] !== column.type || !["eq", "lte", "gte"].includes(item.filter.op)
        || (item.filter.op !== "eq" && column.type !== "number")) invalid("filter binding");
      filter = { controlId: control.id, columnId: column.id, op: item.filter.op };
    }
    const valueColumn = item.valueColumn === undefined ? undefined : columns.get(item.valueColumn);
    const labelColumn = item.labelColumn === undefined ? undefined : columns.get(item.labelColumn);
    if (item.kind === "bar") {
      if (valueColumn?.type !== "number" || labelColumn?.type !== "string" || item.aggregate !== undefined) invalid("bar binding");
    } else if (item.kind === "metric") {
      if (!["count", "sum", "mean"].includes(item.aggregate) || item.labelColumn !== undefined
        || (item.aggregate === "count" ? item.valueColumn !== undefined : valueColumn?.type !== "number")) invalid("metric binding");
    } else if (item.valueColumn !== undefined || item.labelColumn !== undefined || item.aggregate !== undefined) invalid("table binding");
    return { id: identifier(item.id, "view ID"), title: text(item.title, 512, "view title"), kind: item.kind, datasetId: item.datasetId,
      filter, valueColumn: item.valueColumn, labelColumn: item.labelColumn, aggregate: item.aggregate };
  });
  unique(views, (item) => item.id, "view");
  return { controls, datasets, views };
}

function evaluateInteractive(content, input = {}) {
  object(input, content.controls.map(({ id }) => id), "control values");
  const controls = Object.fromEntries(content.controls.map((control) => [control.id, selectedValue(control, Object.hasOwn(input, control.id) ? input[control.id] : control.initial)]));
  const datasets = new Map(content.datasets.map((data) => [data.id, data]));
  const views = content.views.map((view) => {
    const data = datasets.get(view.datasetId);
    const index = (id) => data.columns.findIndex((column) => column.id === id);
    let rows = data.rows;
    if (view.filter) {
      const { columnId, controlId, op } = view.filter;
      const position = index(columnId), threshold = controls[controlId];
      rows = rows.filter((row) => op === "eq" ? row[position] === threshold : op === "lte" ? row[position] <= threshold : row[position] >= threshold);
    }
    const header = { id: view.id, title: view.title, kind: view.kind };
    if (view.kind === "metric") {
      const offset = index(view.valueColumn);
      const sum = view.aggregate === "count" ? rows.length : rows.reduce((total, row) => total + row[offset], 0);
      return { ...header, value: view.aggregate === "mean" ? (rows.length ? sum / rows.length : null) : sum };
    }
    if (view.kind === "bar") return { ...header, points: rows.map((row) => ({ label: row[index(view.labelColumn)], value: row[index(view.valueColumn)] })) };
    return { ...header, columns: data.columns, rows };
  });
  return { controls, views };
}

function verification(value) {
  object(value, ["overview", "checks", "recordingIds"], "verification report");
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
  return { overview: text(value.overview, 16_384, "verification overview"), checks, recordingIds };
}

async function validatePublication(scope, value, resolveRecording) {
  object(value, ["id", "baseRevision", "kind", "title", "content", "sourceRequestId"], "publication");
  if (!KINDS.has(value.kind)) invalid("kind");
  const id = value.id === undefined ? undefined : identifier(value.id, "ID");
  const baseRevision = id ? integer(value.baseRevision, 1, Number.MAX_SAFE_INTEGER, "base revision") : undefined;
  if (!id && value.baseRevision !== undefined) invalid("base revision for new artifact");
  const sourceRequestId = value.sourceRequestId === undefined ? undefined : identifier(value.sourceRequestId, "feedback request ID");
  const content = { plan, architecture, interactive, verification }[value.kind](value.content);
  const json = JSON.stringify(content);
  if (Buffer.byteLength(json, "utf8") > 512 * 1024) invalid("content size");
  const references = value.kind === "architecture" ? content.nodes.map((node) => node.source)
    : value.kind === "plan" ? content.sections.flatMap((section) => section.files) : value.kind === "verification" ? content.checks.map((check) => check.source) : [];
  for (const reference of references.filter(Boolean)) {
    const file = await inspectWorkspacePath(scope.root, reference.path);
    if (!file.info && value.kind !== "plan") invalid("unavailable source link");
  }
  for (const recordingId of content.recordingIds ?? []) {
    const proof = await resolveRecording?.(scope, recordingId);
    if (!proof || proof.id !== recordingId || proof.available !== true || typeof proof.root !== "string" || pathKey(proof.root) !== scope.key
      || proof.sessionId !== scope.sessionId || (proof.taskId ?? "") !== scope.taskId) invalid("unavailable browser recording");
  }
  return { id, baseRevision, kind: value.kind, title: text(value.title, 512, "title"), json, sourceRequestId };
}

module.exports = { object, identifier, text, integer, array, validatePublication, evaluateInteractive };
