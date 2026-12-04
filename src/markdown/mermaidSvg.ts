export type MermaidKind = "flowchart" | "sequence" | "state" | "pie" | "er";

export interface SvgNode {
  tag: string;
  attrs?: Record<string, string | number>;
  children?: (SvgNode | string)[];
}

export interface MermaidRenderResult {
  kind: MermaidKind;
  width: number;
  height: number;
  viewBox: string;
  defs?: SvgNode[];
  nodes: SvgNode[];
  error?: string;
}

const el = (tag: string, attrs?: Record<string, string | number>, children?: (SvgNode | string)[]): SvgNode =>
  children ? { tag, attrs, children } : { tag, attrs };

const C_BG = "var(--wb-raised, #202026)";
const C_PANEL = "var(--wb-panel, #17171c)";
const C_BORDER = "var(--wb-border, #3e3e48)";
const C_TEXT = "var(--wb-text, #ededf2)";
const C_META = "var(--wb-meta, #9b9ba8)";
const C_ACCENT = "var(--wb-accent, #c97a4b)";
const C_GOOD = "var(--wb-good, #4caf78)";
const C_WAIT = "var(--wb-wait, #d4a44a)";
const C_BAD = "var(--wb-fail, #d46262)";
const FONT_UI = "var(--wb-font-ui, system-ui, -apple-system, sans-serif)";

function cleanLabel(raw: string): string {
  let text = raw.trim();
  if ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'"))) {
    text = text.slice(1, -1);
  }
  return text.replace(/<br\s*\/?>/gi, "\n").replace(/\\n/g, "\n").trim();
}

function measureTextWidth(text: string, charPx = 7.6): number {
  let max = 0;
  for (const line of text.split("\n")) {
    let w = 0;
    for (const ch of line) {
      w += ch.charCodeAt(0) > 0x2e7f ? charPx * 1.75 : charPx;
    }
    if (w > max) max = w;
  }
  return max;
}

function renderMultilineText(
  text: string,
  x: number,
  y: number,
  opts: { fill?: string; size?: number; weight?: number; anchor?: string } = {},
): SvgNode {
  const lines = text.split("\n");
  const size = opts.size ?? 12.5;
  const lineH = size * 1.35;
  const startY = y - ((lines.length - 1) * lineH) / 2;
  return el(
    "text",
    {
      x,
      y: startY,
      fill: opts.fill ?? C_TEXT,
      "font-family": FONT_UI,
      "font-size": size,
      "font-weight": opts.weight ?? 400,
      "text-anchor": opts.anchor ?? "middle",
      "dominant-baseline": "central",
    },
    lines.map((line, i) =>
      el("tspan", { x, dy: i === 0 ? 0 : lineH }, [line]),
    ),
  );
}

function arrowDefs(prefix: string): SvgNode[] {
  return [
    el("marker", {
      id: `${prefix}-arrow`,
      viewBox: "0 0 10 10",
      refX: 8.5,
      refY: 5,
      markerWidth: 7,
      markerHeight: 7,
      orient: "auto-start-reverse",
    }, [el("path", { d: "M 0 1.2 L 9 5 L 0 8.8 z", fill: C_META })]),
    el("marker", {
      id: `${prefix}-arrow-accent`,
      viewBox: "0 0 10 10",
      refX: 8.5,
      refY: 5,
      markerWidth: 7,
      markerHeight: 7,
      orient: "auto-start-reverse",
    }, [el("path", { d: "M 0 1.2 L 9 5 L 0 8.8 z", fill: C_ACCENT })]),
    el("marker", {
      id: `${prefix}-cross`,
      viewBox: "0 0 10 10",
      refX: 5,
      refY: 5,
      markerWidth: 7,
      markerHeight: 7,
      orient: "auto",
    }, [el("path", { d: "M 1.5 1.5 L 8.5 8.5 M 8.5 1.5 L 1.5 8.5", stroke: C_BAD, "stroke-width": 1.6 })]),
  ];
}

// ============================================================
// 1. Flowchart / Graph Renderer
// ============================================================
type FlowShape = "rect" | "round" | "stadium" | "diamond" | "circle" | "subroutine" | "db" | "hex" | "start" | "end";
interface FlowNode {
  id: string;
  label: string;
  shape: FlowShape;
  subgraph?: string;
}
interface FlowEdge {
  from: string;
  to: string;
  label?: string;
  style: "solid" | "dashed" | "thick" | "open";
}
interface FlowSubgraph {
  id: string;
  title: string;
  nodes: string[];
}

function parseNodeToken(raw: string): { id: string; label?: string; shape?: FlowShape } {
  const s = raw.trim().replace(/;$/, "").trim();
  const patterns: [RegExp, FlowShape][] = [
    [/^([A-Za-z0-9_.-]+)\(\[([\s\S]+)\]\)$/, "stadium"],
    [/^([A-Za-z0-9_.-]+)\(\(([\s\S]+)\)\)$/, "circle"],
    [/^([A-Za-z0-9_.-]+)\[\[([\s\S]+)\]\]$/, "subroutine"],
    [/^([A-Za-z0-9_.-]+)\[\(([\s\S]+)\)\]$/, "db"],
    [/^([A-Za-z0-9_.-]+)\{\{([\s\S]+)\}\}$/, "hex"],
    [/^([A-Za-z0-9_.-]+)\{([\s\S]+)\}$/, "diamond"],
    [/^([A-Za-z0-9_.-]+)\(([\s\S]+)\)$/, "round"],
    [/^([A-Za-z0-9_.-]+)\[([\s\S]+)\]$/, "rect"],
  ];
  for (const [re, shape] of patterns) {
    const m = re.exec(s);
    if (m) return { id: m[1], label: cleanLabel(m[2]), shape };
  }
  const idMatch = /^([A-Za-z0-9_.-]+)/.exec(s);
  return { id: idMatch ? idMatch[1] : s };
}

const EDGE_RE =
  /(-->\|([^|]*)\||-\.->\|([^|]*)\||==>\|([^|]*)\||---\|([^|]*)\||--\s+(.+?)\s+-->|-\.\s+(.+?)\s+\.->|==\s+(.+?)\s+==>|-->|-\.->|==>|---)/;

function splitFlowChain(line: string): { parts: string[]; edges: { label?: string; style: FlowEdge["style"] }[] } {
  const parts: string[] = [];
  const edges: { label?: string; style: FlowEdge["style"] }[] = [];
  let rest = line;
  while (true) {
    const m = EDGE_RE.exec(rest);
    if (!m) {
      parts.push(rest.trim());
      break;
    }
    parts.push(rest.slice(0, m.index).trim());
    const token = m[1];
    const label = m[2] ?? m[3] ?? m[4] ?? m[5] ?? m[6] ?? m[7] ?? m[8];
    const style: FlowEdge["style"] = token.includes("-.")
      ? "dashed"
      : token.includes("==")
        ? "thick"
        : token.startsWith("---")
          ? "open"
          : "solid";
    edges.push({ label: label ? cleanLabel(label) : undefined, style });
    rest = rest.slice(m.index + token.length);
  }
  return { parts, edges };
}

function layoutLayeredGraph(
  nodeMap: Map<string, FlowNode>,
  edges: FlowEdge[],
  subgraphs: FlowSubgraph[],
  direction: "TD" | "TB" | "BT" | "LR" | "RL",
  kind: MermaidKind,
): MermaidRenderResult {
  const horizontal = direction === "LR" || direction === "RL";
  const reverse = direction === "BT" || direction === "RL";
  const ids = [...nodeMap.keys()];
  if (!ids.length) {
    return { kind, width: 240, height: 64, viewBox: "0 0 240 64", nodes: [renderMultilineText("Empty diagram", 120, 32, { fill: C_META })] };
  }

  // Assign layers via cycle-safe longest-path topological pass.
  const outAdj = new Map<string, string[]>();
  const inDeg = new Map<string, number>();
  for (const id of ids) { outAdj.set(id, []); inDeg.set(id, 0); }
  for (const e of edges) {
    if (e.from === e.to) continue;
    outAdj.get(e.from)?.push(e.to);
    inDeg.set(e.to, (inDeg.get(e.to) ?? 0) + 1);
  }

  const layer = new Map<string, number>();
  const queue: string[] = ids.filter((id) => (inDeg.get(id) ?? 0) === 0);
  if (!queue.length) queue.push(ids[0]);
  for (const id of queue) layer.set(id, 0);

  const visited = new Set<string>();
  const order: string[] = [];
  let head = 0;
  while (head < queue.length) {
    const u = queue[head++];
    if (visited.has(u)) continue;
    visited.add(u);
    order.push(u);
    const uLayer = layer.get(u) ?? 0;
    for (const v of outAdj.get(u) ?? []) {
      if (!visited.has(v)) {
        layer.set(v, Math.max(layer.get(v) ?? 0, uLayer + 1));
      }
      const nextDeg = (inDeg.get(v) ?? 1) - 1;
      inDeg.set(v, nextDeg);
      if (nextDeg <= 0 && !visited.has(v)) queue.push(v);
    }
  }
  for (const id of ids) {
    if (!layer.has(id)) {
      layer.set(id, 0);
      order.push(id);
    }
  }

  // Group into layers & sort by barycenter of incoming neighbors to reduce crossings.
  const maxLayer = Math.max(0, ...layer.values());
  const layers: string[][] = Array.from({ length: maxLayer + 1 }, () => []);
  for (const id of ids) {
    const l = reverse ? maxLayer - (layer.get(id) ?? 0) : (layer.get(id) ?? 0);
    layers[l].push(id);
  }

  const inAdj = new Map<string, string[]>();
  for (const id of ids) inAdj.set(id, []);
  for (const e of edges) inAdj.get(e.to)?.push(e.from);

  const indexInLayer = new Map<string, number>();
  layers.forEach((group) => group.forEach((id, idx) => indexInLayer.set(id, idx)));
  for (let l = 1; l < layers.length; l++) {
    layers[l].sort((a, b) => {
      const avg = (id: string) => {
        const preds = inAdj.get(id) ?? [];
        if (!preds.length) return indexInLayer.get(id) ?? 0;
        return preds.reduce((s, p) => s + (indexInLayer.get(p) ?? 0), 0) / preds.length;
      };
      return avg(a) - avg(b);
    });
    layers[l].forEach((id, idx) => indexInLayer.set(id, idx));
  }

  // Measure each node box.
  const sizes = new Map<string, { w: number; h: number }>();
  for (const [id, node] of nodeMap) {
    if (node.shape === "start" || node.shape === "end") {
      sizes.set(id, { w: 24, h: 24 });
    } else if (node.shape === "circle") {
      const d = Math.max(46, Math.ceil(measureTextWidth(node.label) + 22));
      sizes.set(id, { w: d, h: d });
    } else {
      const lines = node.label.split("\n").length;
      const padX = node.shape === "diamond" ? 42 : node.shape === "hex" ? 36 : 28;
      const padY = node.shape === "diamond" ? 28 : 20;
      const w = Math.max(82, Math.ceil(measureTextWidth(node.label) + padX));
      const h = Math.max(38, lines * 18 + padY);
      sizes.set(id, { w, h });
    }
  }

  const pad = 28;
  const layerGap = horizontal ? 64 : 52;
  const nodeGap = horizontal ? 26 : 32;

  const layerPrimary: number[] = layers.map((group) =>
    Math.max(...group.map((id) => (horizontal ? sizes.get(id)!.w : sizes.get(id)!.h))),
  );
  const layerCross: number[] = layers.map((group) =>
    group.reduce((sum, id, idx) => sum + (horizontal ? sizes.get(id)!.h : sizes.get(id)!.w) + (idx ? nodeGap : 0), 0),
  );
  const maxCross = Math.max(120, ...layerCross);

  const pos = new Map<string, { cx: number; cy: number; w: number; h: number }>();
  let primaryCursor = pad;
  for (let l = 0; l < layers.length; l++) {
    const group = layers[l];
    const span = layerCross[l];
    let crossCursor = pad + (maxCross - span) / 2;
    for (const id of group) {
      const s = sizes.get(id)!;
      if (horizontal) {
        pos.set(id, { cx: primaryCursor + layerPrimary[l] / 2, cy: crossCursor + s.h / 2, w: s.w, h: s.h });
        crossCursor += s.h + nodeGap;
      } else {
        pos.set(id, { cx: crossCursor + s.w / 2, cy: primaryCursor + layerPrimary[l] / 2, w: s.w, h: s.h });
        crossCursor += s.w + nodeGap;
      }
    }
    primaryCursor += layerPrimary[l] + layerGap;
  }

  const totalPrimary = primaryCursor - layerGap + pad;
  const totalCross = maxCross + pad * 2;
  const width = Math.ceil(horizontal ? totalPrimary : totalCross);
  const height = Math.ceil(horizontal ? totalCross : totalPrimary);
  const prefix = `m-${kind}`;
  const svgNodes: SvgNode[] = [];

  // Render subgraphs behind edges & nodes.
  for (const sg of subgraphs) {
    const boxes = sg.nodes.map((id) => pos.get(id)).filter((b): b is NonNullable<typeof b> => Boolean(b));
    if (!boxes.length) continue;
    const minX = Math.min(...boxes.map((b) => b.cx - b.w / 2)) - 14;
    const minY = Math.min(...boxes.map((b) => b.cy - b.h / 2)) - 28;
    const maxX = Math.max(...boxes.map((b) => b.cx + b.w / 2)) + 14;
    const maxY = Math.max(...boxes.map((b) => b.cy + b.h / 2)) + 14;
    svgNodes.push(
      el("g", { class: "wb-m-subgraph" }, [
        el("rect", {
          x: minX,
          y: minY,
          width: maxX - minX,
          height: maxY - minY,
          rx: 8,
          fill: C_PANEL,
          stroke: C_BORDER,
          "stroke-dasharray": "4 3",
          "stroke-width": 1,
        }),
        el("text", {
          x: minX + 10,
          y: minY + 14,
          fill: C_META,
          "font-family": FONT_UI,
          "font-size": 12,
          "font-weight": 600,
        }, [sg.title]),
      ]),
    );
  }

  // Render edges.
  for (const edge of edges) {
    const a = pos.get(edge.from);
    const b = pos.get(edge.to);
    if (!a || !b) continue;

    let d: string;
    let lx: number;
    let ly: number;

    if (edge.from === edge.to) {
      const rx = a.cx + a.w / 2;
      d = `M ${rx} ${a.cy - 6} C ${rx + 36} ${a.cy - 26}, ${rx + 36} ${a.cy + 26}, ${rx} ${a.cy + 6}`;
      lx = rx + 30;
      ly = a.cy;
    } else if (horizontal) {
      const forward = b.cx >= a.cx;
      const sx = forward ? a.cx + a.w / 2 : a.cx - a.w / 2;
      const sy = a.cy;
      const tx = forward ? b.cx - b.w / 2 : b.cx + b.w / 2;
      const ty = b.cy;
      const dx = Math.max(24, Math.abs(tx - sx) * 0.45);
      const c1x = forward ? sx + dx : sx - dx;
      const c2x = forward ? tx - dx : tx + dx;
      d = `M ${sx} ${sy} C ${c1x} ${sy}, ${c2x} ${ty}, ${tx} ${ty}`;
      lx = (sx + tx) / 2;
      ly = (sy + ty) / 2;
    } else {
      const forward = b.cy >= a.cy;
      const sx = a.cx;
      const sy = forward ? a.cy + a.h / 2 : a.cy - a.h / 2;
      const tx = b.cx;
      const ty = forward ? b.cy - b.h / 2 : b.cy + b.h / 2;
      const dy = Math.max(20, Math.abs(ty - sy) * 0.45);
      const c1y = forward ? sy + dy : sy - dy;
      const c2y = forward ? ty - dy : ty + dy;
      d = `M ${sx} ${sy} C ${sx} ${c1y}, ${tx} ${c2y}, ${tx} ${ty}`;
      lx = (sx + tx) / 2;
      ly = (sy + ty) / 2;
    }

    const attrs: Record<string, string | number> = {
      d,
      fill: "none",
      stroke: edge.style === "thick" ? C_ACCENT : C_META,
      "stroke-width": edge.style === "thick" ? 2.2 : 1.4,
    };
    if (edge.style === "dashed") attrs["stroke-dasharray"] = "5 4";
    if (edge.style !== "open") attrs["marker-end"] = `url(#${prefix}-arrow${edge.style === "thick" ? "-accent" : ""})`;
    svgNodes.push(el("path", attrs));

    if (edge.label) {
      const lw = Math.ceil(measureTextWidth(edge.label, 7) + 12);
      const lh = 20;
      svgNodes.push(
        el("g", {}, [
          el("rect", {
            x: lx - lw / 2,
            y: ly - lh / 2,
            width: lw,
            height: lh,
            rx: 4,
            fill: C_PANEL,
            stroke: C_BORDER,
            "stroke-width": 1,
          }),
          renderMultilineText(edge.label, lx, ly, { fill: C_META, size: 12 }),
        ]),
      );
    }
  }

  // Render nodes.
  for (const [id, node] of nodeMap) {
    const box = pos.get(id)!;
    const x = box.cx - box.w / 2;
    const y = box.cy - box.h / 2;
    const shapeNodes: SvgNode[] = [];

    if (node.shape === "start") {
      shapeNodes.push(el("circle", { cx: box.cx, cy: box.cy, r: 9, fill: C_ACCENT }));
    } else if (node.shape === "end") {
      shapeNodes.push(
        el("circle", { cx: box.cx, cy: box.cy, r: 10, fill: "none", stroke: C_ACCENT, "stroke-width": 2 }),
        el("circle", { cx: box.cx, cy: box.cy, r: 5.5, fill: C_ACCENT }),
      );
    } else if (node.shape === "diamond") {
      const pts = `${box.cx},${y} ${x + box.w},${box.cy} ${box.cx},${y + box.h} ${x},${box.cy}`;
      shapeNodes.push(el("polygon", { points: pts, fill: C_BG, stroke: C_ACCENT, "stroke-width": 1.3 }));
    } else if (node.shape === "hex") {
      const cut = 12;
      const pts = `${x + cut},${y} ${x + box.w - cut},${y} ${x + box.w},${box.cy} ${x + box.w - cut},${y + box.h} ${x + cut},${y + box.h} ${x},${box.cy}`;
      shapeNodes.push(el("polygon", { points: pts, fill: C_BG, stroke: C_BORDER, "stroke-width": 1.3 }));
    } else if (node.shape === "circle") {
      shapeNodes.push(el("circle", { cx: box.cx, cy: box.cy, r: box.w / 2, fill: C_BG, stroke: C_BORDER, "stroke-width": 1.3 }));
    } else if (node.shape === "db") {
      const ry = 6;
      shapeNodes.push(
        el("path", {
          d: `M ${x} ${y + ry} A ${box.w / 2} ${ry} 0 0 1 ${x + box.w} ${y + ry} L ${x + box.w} ${y + box.h - ry} A ${box.w / 2} ${ry} 0 0 1 ${x} ${y + box.h - ry} Z`,
          fill: C_BG,
          stroke: C_BORDER,
          "stroke-width": 1.3,
        }),
        el("ellipse", { cx: box.cx, cy: y + ry, rx: box.w / 2, ry, fill: C_PANEL, stroke: C_BORDER, "stroke-width": 1.2 }),
      );
    } else if (node.shape === "subroutine") {
      shapeNodes.push(
        el("rect", { x, y, width: box.w, height: box.h, rx: 4, fill: C_BG, stroke: C_BORDER, "stroke-width": 1.3 }),
        el("line", { x1: x + 8, y1: y, x2: x + 8, y2: y + box.h, stroke: C_BORDER, "stroke-width": 1.1 }),
        el("line", { x1: x + box.w - 8, y1: y, x2: x + box.w - 8, y2: y + box.h, stroke: C_BORDER, "stroke-width": 1.1 }),
      );
    } else {
      const rx = node.shape === "stadium" ? box.h / 2 : node.shape === "round" ? 10 : 6;
      shapeNodes.push(el("rect", { x, y, width: box.w, height: box.h, rx, fill: C_BG, stroke: C_BORDER, "stroke-width": 1.3 }));
    }

    if (node.shape !== "start" && node.shape !== "end") {
      shapeNodes.push(renderMultilineText(node.label, box.cx, box.cy, { fill: C_TEXT, size: 12.5 }));
    }
    svgNodes.push(el("g", { class: "wb-m-node", "data-node-id": id }, shapeNodes));
  }

  return { kind, width, height, viewBox: `0 0 ${width} ${height}`, defs: arrowDefs(prefix), nodes: svgNodes };
}

function parseFlowchart(lines: string[], header: string): MermaidRenderResult {
  const dirMatch = /(?:flowchart|graph)\s+(TD|TB|BT|LR|RL)/i.exec(header);
  const direction = (dirMatch?.[1]?.toUpperCase() ?? "TD") as "TD" | "TB" | "BT" | "LR" | "RL";
  const nodeMap = new Map<string, FlowNode>();
  const edges: FlowEdge[] = [];
  const subgraphs: FlowSubgraph[] = [];
  const sgStack: FlowSubgraph[] = [];

  const ensureNode = (raw: string): string | null => {
    const parsed = parseNodeToken(raw);
    if (!parsed.id) return null;
    const existing = nodeMap.get(parsed.id);
    if (!existing) {
      nodeMap.set(parsed.id, {
        id: parsed.id,
        label: parsed.label ?? parsed.id,
        shape: parsed.shape ?? "rect",
      });
    } else {
      if (parsed.label) existing.label = parsed.label;
      if (parsed.shape) existing.shape = parsed.shape;
    }
    const activeSg = sgStack[sgStack.length - 1];
    if (activeSg && !activeSg.nodes.includes(parsed.id)) activeSg.nodes.push(parsed.id);
    return parsed.id;
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("%%") || /^(?:classDef|class|style|linkStyle|click|direction)\b/i.test(line)) continue;
    if (/^subgraph\b/i.test(line)) {
      const rest = line.replace(/^subgraph\s+/i, "").trim();
      const m = /^([A-Za-z0-9_.-]+)\s*\[([\s\S]+)\]$/.exec(rest);
      const sg: FlowSubgraph = m
        ? { id: m[1], title: cleanLabel(m[2]), nodes: [] }
        : { id: rest || `sg_${subgraphs.length}`, title: cleanLabel(rest || "Group"), nodes: [] };
      subgraphs.push(sg);
      sgStack.push(sg);
      continue;
    }
    if (line === "end") {
      sgStack.pop();
      continue;
    }

    const { parts, edges: lineEdges } = splitFlowChain(line);
    if (lineEdges.length === 0) {
      for (const piece of line.split("&")) ensureNode(piece);
      continue;
    }
    for (let i = 0; i < lineEdges.length; i++) {
      const fromIds = parts[i].split("&").map(ensureNode).filter((id): id is string => Boolean(id));
      const toIds = parts[i + 1].split("&").map(ensureNode).filter((id): id is string => Boolean(id));
      for (const from of fromIds) {
        for (const to of toIds) {
          edges.push({ from, to, label: lineEdges[i].label, style: lineEdges[i].style });
        }
      }
    }
  }
  return layoutLayeredGraph(nodeMap, edges, subgraphs, direction, "flowchart");
}

// ============================================================
// 2. State Diagram Renderer
// ============================================================
function parseStateDiagram(lines: string[]): MermaidRenderResult {
  const nodeMap = new Map<string, FlowNode>();
  const edges: FlowEdge[] = [];
  let startCount = 0;
  let endCount = 0;
  let direction: "TD" | "LR" = "TD";

  const ensureState = (raw: string, isTarget: boolean): string => {
    const token = raw.trim();
    if (token === "[*]") {
      const id = isTarget ? `__end_${++endCount}` : `__start_${++startCount}`;
      nodeMap.set(id, { id, label: "", shape: isTarget ? "end" : "start" });
      return id;
    }
    if (!nodeMap.has(token)) {
      nodeMap.set(token, { id: token, label: token, shape: "round" });
    }
    return token;
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("%%") || line === "{" || line === "}") continue;
    const dir = /^direction\s+(LR|TD|TB)/i.exec(line);
    if (dir) { direction = dir[1].toUpperCase() === "LR" ? "LR" : "TD"; continue; }

    const alias = /^state\s+"([^"]+)"\s+as\s+([A-Za-z0-9_.-]+)/i.exec(line);
    if (alias) {
      nodeMap.set(alias[2], { id: alias[2], label: cleanLabel(alias[1]), shape: "round" });
      continue;
    }

    const trans = /^(\[\*\]|[A-Za-z0-9_.-]+)\s*-->\s*(\[\*\]|[A-Za-z0-9_.-]+)(?:\s*:\s*(.+))?$/.exec(line);
    if (trans) {
      const from = ensureState(trans[1], false);
      const to = ensureState(trans[2], true);
      edges.push({ from, to, label: trans[3] ? cleanLabel(trans[3]) : undefined, style: "solid" });
      continue;
    }

    const desc = /^([A-Za-z0-9_.-]+)\s*:\s*(.+)$/.exec(line);
    if (desc) {
      const existing = nodeMap.get(desc[1]);
      const text = cleanLabel(desc[2]);
      if (existing) existing.label = `${desc[1]}\n${text}`;
      else nodeMap.set(desc[1], { id: desc[1], label: `${desc[1]}\n${text}`, shape: "round" });
    }
  }
  return layoutLayeredGraph(nodeMap, edges, [], direction, "state");
}

// ============================================================
// 3. Sequence Diagram Renderer
// ============================================================
interface SeqParticipant { id: string; label: string }
type SeqEvent =
  | { kind: "msg"; from: string; to: string; label: string; dashed: boolean; cross: boolean }
  | { kind: "note"; over: string[]; text: string }
  | { kind: "frame"; tag: string; label: string; startRow: number; endRow: number };

function parseSequenceDiagram(lines: string[]): MermaidRenderResult {
  const participants: SeqParticipant[] = [];
  const participantMap = new Map<string, SeqParticipant>();
  const ensure = (id: string, label?: string) => {
    const key = id.trim();
    const existing = participantMap.get(key);
    if (existing) {
      if (label) existing.label = cleanLabel(label);
      return existing;
    }
    const created = { id: key, label: cleanLabel(label ?? key) };
    participantMap.set(key, created);
    participants.push(created);
    return created;
  };

  const events: SeqEvent[] = [];
  const frameStack: { tag: string; label: string; startRow: number }[] = [];
  let rowIndex = 0;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("%%") || /^(?:autonumber|activate|deactivate)\b/i.test(line)) continue;

    const decl = /^(?:participant|actor)\s+([A-Za-z0-9_.-]+)(?:\s+as\s+(.+))?$/i.exec(line);
    if (decl) { ensure(decl[1], decl[2]); continue; }

    const frameStart = /^(loop|alt|opt|par|critical|break)\s*(.*)$/i.exec(line);
    if (frameStart) {
      frameStack.push({ tag: frameStart[1], label: cleanLabel(frameStart[2]), startRow: rowIndex });
      continue;
    }
    if (/^else\b/i.test(line)) continue;
    if (line === "end") {
      const open = frameStack.pop();
      if (open) events.push({ kind: "frame", tag: open.tag, label: open.label, startRow: open.startRow, endRow: Math.max(open.startRow, rowIndex - 1) });
      continue;
    }

    const note = /^Note\s+(?:(left|right)\s+of|over)\s+([^:]+):\s*(.+)$/i.exec(line);
    if (note) {
      const targets = note[2].split(",").map((s) => ensure(s.trim()).id);
      events.push({ kind: "note", over: targets, text: cleanLabel(note[3]) });
      rowIndex++;
      continue;
    }

    const msg = /^([A-Za-z0-9_.-]+)\s*(--?>>?|--?x|--?\))\s*([+-]?[A-Za-z0-9_.-]+)\s*:\s*(.*)$/.exec(line);
    if (msg) {
      const from = ensure(msg[1]).id;
      const to = ensure(msg[3].replace(/^[+-]/, "")).id;
      const arrow = msg[2];
      events.push({
        kind: "msg",
        from,
        to,
        label: cleanLabel(msg[4]),
        dashed: arrow.startsWith("--"),
        cross: arrow.endsWith("x"),
      });
      rowIndex++;
    }
  }

  if (!participants.length) {
    return { kind: "sequence", width: 240, height: 64, viewBox: "0 0 240 64", nodes: [renderMultilineText("Empty sequence", 120, 32, { fill: C_META })] };
  }

  const colW = Math.max(132, ...participants.map((p) => Math.ceil(measureTextWidth(p.label) + 34)));
  const colGap = 28;
  const padX = 28;
  const topY = 20;
  const boxH = 34;
  const rowH = 44;
  const msgEvents = events.filter((e) => e.kind !== "frame");
  const bodyTop = topY + boxH + 24;
  const bodyHeight = Math.max(1, msgEvents.length) * rowH + 16;
  const botY = bodyTop + bodyHeight;
  const width = padX * 2 + participants.length * colW + Math.max(0, participants.length - 1) * colGap;
  const height = botY + boxH + 20;

  const colX = new Map<string, number>();
  participants.forEach((p, idx) => colX.set(p.id, padX + idx * (colW + colGap) + colW / 2));

  const svgNodes: SvgNode[] = [];
  const prefix = "m-seq";

  // Lifelines.
  for (const p of participants) {
    const cx = colX.get(p.id)!;
    svgNodes.push(el("line", { x1: cx, y1: topY + boxH, x2: cx, y2: botY, stroke: C_BORDER, "stroke-dasharray": "4 4", "stroke-width": 1.2 }));
  }

  // Frames (loop / alt / opt).
  for (const ev of events) {
    if (ev.kind !== "frame") continue;
    const fy = bodyTop + ev.startRow * rowH - 18;
    const fh = (ev.endRow - ev.startRow + 1) * rowH + 12;
    svgNodes.push(
      el("g", {}, [
        el("rect", { x: padX - 10, y: fy, width: width - padX * 2 + 20, height: fh, rx: 6, fill: "none", stroke: C_BORDER, "stroke-width": 1.1 }),
        el("rect", { x: padX - 10, y: fy, width: Math.max(54, ev.tag.length * 9 + 18), height: 20, rx: 4, fill: C_PANEL, stroke: C_BORDER }),
        el("text", { x: padX - 2, y: fy + 10, fill: C_ACCENT, "font-family": FONT_UI, "font-size": 12, "font-weight": 600, "dominant-baseline": "central" }, [ev.tag]),
        ...(ev.label ? [el("text", { x: padX + Math.max(54, ev.tag.length * 9 + 18) + 4, y: fy + 10, fill: C_META, "font-family": FONT_UI, "font-size": 12, "dominant-baseline": "central" }, [`[${ev.label}]`])] : []),
      ]),
    );
  }

  // Messages and notes.
  msgEvents.forEach((ev, idx) => {
    const y = bodyTop + idx * rowH + 16;
    if (ev.kind === "note") {
      const xs = ev.over.map((id) => colX.get(id) ?? padX);
      const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
      const nw = Math.max(100, Math.ceil(measureTextWidth(ev.text, 7) + 20));
      svgNodes.push(
        el("g", {}, [
          el("rect", { x: cx - nw / 2, y: y - 13, width: nw, height: 26, rx: 4, fill: C_PANEL, stroke: C_ACCENT, "stroke-width": 1 }),
          renderMultilineText(ev.text, cx, y, { fill: C_TEXT, size: 12 }),
        ]),
      );
      return;
    }
    if (ev.kind !== "msg") return;
    const x1 = colX.get(ev.from)!;
    const x2 = colX.get(ev.to)!;
    const marker = ev.cross ? `url(#${prefix}-cross)` : `url(#${prefix}-arrow)`;
    if (x1 === x2) {
      svgNodes.push(
        el("path", {
          d: `M ${x1} ${y - 6} H ${x1 + 36} V ${y + 12} H ${x1}`,
          fill: "none",
          stroke: C_META,
          "stroke-width": 1.4,
          ...(ev.dashed ? { "stroke-dasharray": "5 4" } : {}),
          "marker-end": marker,
        }),
        el("text", { x: x1 + 42, y: y + 3, fill: C_TEXT, "font-family": FONT_UI, "font-size": 12, "dominant-baseline": "central" }, [ev.label]),
      );
    } else {
      const midX = (x1 + x2) / 2;
      svgNodes.push(
        el("line", {
          x1,
          y1: y,
          x2,
          y2: y,
          stroke: C_META,
          "stroke-width": 1.4,
          ...(ev.dashed ? { "stroke-dasharray": "5 4" } : {}),
          "marker-end": marker,
        }),
        el("text", { x: midX, y: y - 10, fill: C_TEXT, "font-family": FONT_UI, "font-size": 12, "text-anchor": "middle" }, [ev.label]),
      );
    }
  });

  // Top & bottom participant boxes.
  for (const boxY of [topY, botY]) {
    for (const p of participants) {
      const cx = colX.get(p.id)!;
      svgNodes.push(
        el("g", {}, [
          el("rect", { x: cx - colW / 2, y: boxY, width: colW, height: boxH, rx: 6, fill: C_BG, stroke: C_BORDER, "stroke-width": 1.3 }),
          renderMultilineText(p.label, cx, boxY + boxH / 2, { fill: C_TEXT, size: 12.5, weight: 600 }),
        ]),
      );
    }
  }

  return { kind: "sequence", width, height, viewBox: `0 0 ${width} ${height}`, defs: arrowDefs(prefix), nodes: svgNodes };
}

// ============================================================
// 4. Pie Chart Renderer
// ============================================================
const PIE_PALETTE = [
  C_ACCENT,
  C_GOOD,
  C_WAIT,
  C_BAD,
  `color-mix(in srgb, ${C_ACCENT} 55%, ${C_GOOD})`,
  `color-mix(in srgb, ${C_ACCENT} 55%, ${C_TEXT})`,
  `color-mix(in srgb, ${C_GOOD} 60%, ${C_WAIT})`,
  `color-mix(in srgb, ${C_BAD} 60%, ${C_WAIT})`,
];

function parsePieChart(lines: string[], header: string): MermaidRenderResult {
  let title = /title\s+(.+)$/i.exec(header)?.[1]?.trim() ?? "";
  const slices: { label: string; value: number }[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("%%")) continue;
    const t = /^title\s+(.+)$/i.exec(line);
    if (t) { title = cleanLabel(t[1]); continue; }
    const entry = /^"([^"]+)"\s*:\s*([0-9]+(?:\.[0-9]+)?)$/.exec(line);
    if (entry) {
      const value = Number.parseFloat(entry[2]);
      if (value > 0) slices.push({ label: entry[1], value });
    }
  }

  const total = slices.reduce((sum, s) => sum + s.value, 0);
  if (!slices.length || total <= 0) {
    return { kind: "pie", width: 240, height: 64, viewBox: "0 0 240 64", nodes: [renderMultilineText("Empty pie chart", 120, 32, { fill: C_META })] };
  }

  const radius = 78;
  const cx = 108;
  const topOffset = title ? 36 : 16;
  const cy = topOffset + radius + 12;
  const legendX = cx + radius + 34;
  const maxLegendW = Math.max(120, ...slices.map((s) => Math.ceil(measureTextWidth(`${s.label} (100%)`, 7.2) + 28)));
  const width = Math.ceil(legendX + maxLegendW + 20);
  const height = Math.ceil(Math.max(cy + radius + 24, topOffset + slices.length * 24 + 28));
  const svgNodes: SvgNode[] = [];

  if (title) {
    svgNodes.push(el("text", { x: width / 2, y: 22, fill: C_TEXT, "font-family": FONT_UI, "font-size": 13, "font-weight": 600, "text-anchor": "middle" }, [title]));
  }

  let angle = -Math.PI / 2;
  slices.forEach((slice, idx) => {
    const color = PIE_PALETTE[idx % PIE_PALETTE.length];
    const frac = slice.value / total;
    const sweep = frac * Math.PI * 2;
    if (slices.length === 1) {
      svgNodes.push(el("circle", { cx, cy, r: radius, fill: color, stroke: C_PANEL, "stroke-width": 1.5 }));
    } else {
      const x1 = cx + radius * Math.cos(angle);
      const y1 = cy + radius * Math.sin(angle);
      const x2 = cx + radius * Math.cos(angle + sweep);
      const y2 = cy + radius * Math.sin(angle + sweep);
      const largeArc = sweep > Math.PI ? 1 : 0;
      const d = `M ${cx} ${cy} L ${x1.toFixed(2)} ${y1.toFixed(2)} A ${radius} ${radius} 0 ${largeArc} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} Z`;
      svgNodes.push(el("path", { d, fill: color, stroke: C_PANEL, "stroke-width": 1.5 }));
    }
    angle += sweep;

    const ly = topOffset + 22 + idx * 24;
    const pct = Math.round(frac * 100);
    svgNodes.push(
      el("g", {}, [
        el("rect", { x: legendX, y: ly - 6, width: 12, height: 12, rx: 3, fill: color }),
        el("text", { x: legendX + 18, y: ly, fill: C_TEXT, "font-family": FONT_UI, "font-size": 12, "dominant-baseline": "central" }, [`${slice.label} (${pct}%)`]),
      ]),
    );
  });

  return { kind: "pie", width, height, viewBox: `0 0 ${width} ${height}`, nodes: svgNodes };
}

// ============================================================
// 5. Entity-Relationship Diagram Renderer
// ============================================================
function parseErDiagram(lines: string[]): MermaidRenderResult {
  const entities = new Map<string, string[]>();
  const rels: { from: string; to: string; label: string; card: string }[] = [];
  let activeEntity: string | null = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("%%")) continue;
    if (activeEntity) {
      if (line === "}") { activeEntity = null; continue; }
      entities.get(activeEntity)?.push(line);
      continue;
    }
    const blockStart = /^([A-Za-z0-9_-]+)\s*\{$/.exec(line);
    if (blockStart) {
      activeEntity = blockStart[1];
      if (!entities.has(activeEntity)) entities.set(activeEntity, []);
      continue;
    }
    const rel = /^([A-Za-z0-9_-]+)\s+([|o}{]+--[|o}{]+|[|o}{]+\.\.[|o}{]+)\s+([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (rel) {
      if (!entities.has(rel[1])) entities.set(rel[1], []);
      if (!entities.has(rel[3])) entities.set(rel[3], []);
      rels.push({ from: rel[1], to: rel[3], card: rel[2], label: cleanLabel(rel[4]) });
    }
  }

  const nodeMap = new Map<string, FlowNode>();
  for (const [name, attrs] of entities) {
    const label = attrs.length ? `${name}\n${attrs.slice(0, 6).join("\n")}` : name;
    nodeMap.set(name, { id: name, label, shape: "rect" });
  }
  const edges: FlowEdge[] = rels.map((r) => ({
    from: r.from,
    to: r.to,
    label: r.label ? `${r.label}` : r.card,
    style: r.card.includes("..") ? "dashed" : "solid",
  }));
  return layoutLayeredGraph(nodeMap, edges, [], "LR", "er");
}

export function parseMermaidDiagram(source: string): MermaidRenderResult {
  const rawLines = source.replace(/\r\n/g, "\n").split("\n");
  const firstIdx = rawLines.findIndex((l) => {
    const t = l.trim();
    return Boolean(t) && !t.startsWith("%%");
  });
  if (firstIdx === -1) {
    return { kind: "flowchart", width: 240, height: 64, viewBox: "0 0 240 64", nodes: [], error: "Empty Mermaid diagram" };
  }
  const header = rawLines[firstIdx].trim();
  const body = rawLines.slice(firstIdx + 1);

  if (/^(?:flowchart|graph)\b/i.test(header)) return parseFlowchart(body, header);
  if (/^sequenceDiagram\b/i.test(header)) return parseSequenceDiagram(body);
  if (/^stateDiagram(?:-v2)?\b/i.test(header)) return parseStateDiagram(body);
  if (/^pie\b/i.test(header)) return parsePieChart(body, header);
  if (/^erDiagram\b/i.test(header)) return parseErDiagram(body);

  return {
    kind: "flowchart",
    width: 300,
    height: 64,
    viewBox: "0 0 300 64",
    nodes: [],
    error: `Unsupported Mermaid diagram type: ${header.split(/\s+/)[0]}`,
  };
}

function escapeXml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function serializeSvgNode(node: SvgNode | string): string {
  if (typeof node === "string") return escapeXml(node);
  const attrs = node.attrs
    ? Object.entries(node.attrs)
        .map(([k, v]) => ` ${k}="${escapeXml(String(v))}"`)
        .join("")
    : "";
  const children = node.children?.map(serializeSvgNode).join("") ?? "";
  return children ? `<${node.tag}${attrs}>${children}</${node.tag}>` : `<${node.tag}${attrs}/>`;
}

export function serializeMermaidSvg(result: MermaidRenderResult): string {
  const defs = result.defs?.length ? `<defs>${result.defs.map(serializeSvgNode).join("")}</defs>` : "";
  const body = result.nodes.map(serializeSvgNode).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${escapeXml(result.viewBox)}" width="${result.width}" height="${result.height}">${defs}${body}</svg>`;
}

export function renderMermaidToSvg(source: string): string {
  return serializeMermaidSvg(parseMermaidDiagram(source));
}
