import { useId, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, Search, X } from "lucide-react";
import type { EvaluatedView, ViewSort } from "../../electron/artifacts/contracts";
import type { ArtifactText } from "../artifactCopy";
import type { Locale } from "../types";
import { computeTicks, filterGridRows, sortGridRows } from "./studioHelpers";

export { computeTicks, filterGridRows, sortGridRows };

const SERIES_COLORS = [
  "var(--wb-accent)",
  "var(--wb-good)",
  "var(--wb-wait)",
  "var(--wb-fail)",
  "color-mix(in srgb, var(--wb-accent) 60%, var(--wb-good))",
  "color-mix(in srgb, var(--wb-accent) 60%, var(--wb-text))",
];

type TableView = Extract<EvaluatedView, { kind: "table" }>;
type LineOrAreaView = Extract<EvaluatedView, { kind: "line" | "area" }>;
type ScatterView = Extract<EvaluatedView, { kind: "scatter" }>;

export function SortableDataGrid({
  view,
  text,
  locale,
}: {
  view: TableView;
  text: ArtifactText;
  locale: Locale;
}) {
  const number = useMemo(() => new Intl.NumberFormat(locale, { maximumFractionDigits: 6 }), [locale]);
  const [sort, setSort] = useState<ViewSort | null>(view.defaultSort ?? null);
  const [query, setQuery] = useState("");
  const sortable = view.sortable !== false;
  const filterable = view.filterable !== false;

  const processed = useMemo(() => {
    const filtered = filterable ? filterGridRows(view.rows, query) : view.rows;
    return sortable ? sortGridRows(filtered, view.columns, sort) : filtered;
  }, [view.rows, view.columns, filterable, query, sortable, sort]);

  const toggleSort = (columnId: string) => {
    if (!sortable) return;
    setSort((prev) => {
      if (!prev || prev.columnId !== columnId) return { columnId, direction: "asc" };
      if (prev.direction === "asc") return { columnId, direction: "desc" };
      return null;
    });
  };

  return (
    <div className="wb-grid-wrap" data-grid-view={view.id}>
      {filterable && view.rows.length > 0 ? (
        <div className="wb-grid-toolbar">
          <div className="wb-grid-search">
            <Search size={13} aria-hidden="true" />
            <input
              type="search"
              value={query}
              aria-label={text.gridFilter}
              placeholder={text.gridFilterPlaceholder}
              onChange={(event) => setQuery(event.currentTarget.value)}
            />
            {query ? (
              <button
                type="button"
                className="wb-icon-btn"
                aria-label={text.clearFilter}
                onClick={() => setQuery("")}
              >
                <X size={12} aria-hidden="true" />
              </button>
            ) : null}
          </div>
          <span className="wb-grid-count">
            {text.gridRows
              .replace("{shown}", String(processed.length))
              .replace("{total}", String(view.rows.length))}
          </span>
        </div>
      ) : null}
      <div className="wb-artifact-table" tabIndex={0} aria-label={view.title}>
        <table>
          <thead>
            <tr>
              {view.columns.map((column) => {
                const active = sort?.columnId === column.id;
                const ariaSort = !sortable
                  ? undefined
                  : active
                    ? sort.direction === "asc" ? "ascending" : "descending"
                    : "none";
                return (
                  <th scope="col" key={column.id} aria-sort={ariaSort}>
                    {sortable ? (
                      <button
                        type="button"
                        className="wb-grid-sort-btn"
                        data-sorted={active ? sort.direction : "none"}
                        onClick={() => toggleSort(column.id)}
                      >
                        <span>{column.label}</span>
                        {active && sort.direction === "asc" ? (
                          <ArrowUp size={12} aria-hidden="true" />
                        ) : active && sort.direction === "desc" ? (
                          <ArrowDown size={12} aria-hidden="true" />
                        ) : (
                          <ArrowUpDown size={12} aria-hidden="true" />
                        )}
                      </button>
                    ) : (
                      column.label
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {processed.map((row, index) => (
              <tr key={index}>
                {row.map((value, cell) => (
                  <td key={cell}>{typeof value === "number" ? number.format(value) : String(value)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {!processed.length ? <p className="wb-artifact-muted">{text.emptyData}</p> : null}
      </div>
    </div>
  );
}

export function InteractiveLineAreaChart({
  view,
  text,
  locale,
}: {
  view: LineOrAreaView;
  text: ArtifactText;
  locale: Locale;
}) {
  const gradPrefix = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const number = useMemo(() => new Intl.NumberFormat(locale, { maximumFractionDigits: 4 }), [locale]);
  const [hiddenSeries, setHiddenSeries] = useState<string[]>([]);
  const [hovered, setHovered] = useState<{ series: string; label: string; value: number; color: string } | null>(null);

  const grouped = useMemo(() => {
    const labels: string[] = [];
    const labelSet = new Set<string>();
    const seriesMap = new Map<string, Array<{ label: string; value: number; index: number }>>();
    for (const point of view.points) {
      if (!labelSet.has(point.label)) {
        labelSet.add(point.label);
        labels.push(point.label);
      }
      const key = point.series ?? view.title;
      const list = seriesMap.get(key) ?? [];
      list.push({ label: point.label, value: point.value, index: labels.indexOf(point.label) });
      seriesMap.set(key, list);
    }
    return { labels, series: [...seriesMap.entries()] };
  }, [view.points, view.title]);

  if (!view.points.length) return <p className="wb-artifact-muted">{text.emptyData}</p>;

  const visibleSeries = grouped.series.filter(([name]) => !hiddenSeries.includes(name));
  const visibleValues = visibleSeries.flatMap(([, pts]) => pts.map((p) => p.value));
  const rawMin = visibleValues.length ? Math.min(0, ...visibleValues) : 0;
  const rawMax = visibleValues.length ? Math.max(...visibleValues) : 1;
  const yAxis = computeTicks(rawMin, rawMax, 4);

  const width = 560;
  const height = 228;
  const pad = { top: 18, right: 18, bottom: 38, left: 54 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const xCount = Math.max(1, grouped.labels.length);
  const xFor = (idx: number) =>
    xCount === 1 ? pad.left + plotW / 2 : pad.left + (idx / (xCount - 1)) * plotW;
  const ySpan = Math.max(1e-9, yAxis.max - yAxis.min);
  const yFor = (val: number) => pad.top + plotH - ((val - yAxis.min) / ySpan) * plotH;
  const baselineY = yFor(Math.max(yAxis.min, Math.min(0, yAxis.max)));
  const labelStride = Math.max(1, Math.ceil(grouped.labels.length / 7));

  const toggleSeries = (name: string) => {
    setHiddenSeries((prev) => prev.includes(name) ? prev.filter((item) => item !== name) : [...prev, name]);
  };

  return (
    <div className="wb-chart-card" data-chart-kind={view.kind}>
      {grouped.series.length > 1 ? (
        <div className="wb-chart-legend" role="group" aria-label={text.chartLegend}>
          {grouped.series.map(([name], index) => {
            const color = SERIES_COLORS[index % SERIES_COLORS.length];
            const hidden = hiddenSeries.includes(name);
            return (
              <button
                key={name}
                type="button"
                className="wb-chart-legend-item"
                aria-pressed={!hidden}
                data-hidden={hidden}
                onClick={() => toggleSeries(name)}
              >
                <span className="wb-chart-swatch" style={{ background: color }} aria-hidden="true" />
                <span>{name}</span>
              </button>
            );
          })}
        </div>
      ) : null}
      <div className="wb-chart-stage">
        <svg viewBox={`0 0 ${width} ${height}`} className="wb-chart-svg" role="img" aria-label={view.title}>
          <defs>
            {grouped.series.map(([name], index) => {
              const color = SERIES_COLORS[index % SERIES_COLORS.length];
              return (
                <linearGradient key={name} id={`${gradPrefix}-area-${index}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={color} stopOpacity={0.3} />
                  <stop offset="100%" stopColor={color} stopOpacity={0.02} />
                </linearGradient>
              );
            })}
          </defs>
          {yAxis.ticks.map((tick) => {
            const y = yFor(tick);
            return (
              <g key={tick}>
                <line
                  x1={pad.left}
                  y1={y}
                  x2={width - pad.right}
                  y2={y}
                  stroke="var(--wb-border)"
                  strokeDasharray="3 3"
                  strokeWidth={1}
                />
                <text
                  x={pad.left - 8}
                  y={y}
                  fill="var(--wb-meta)"
                  fontSize={12}
                  textAnchor="end"
                  dominantBaseline="central"
                >
                  {number.format(tick)}
                </text>
              </g>
            );
          })}
          <line x1={pad.left} y1={pad.top + plotH} x2={width - pad.right} y2={pad.top + plotH} stroke="var(--wb-border)" strokeWidth={1} />
          {grouped.labels.map((label, idx) => {
            if (idx % labelStride !== 0 && idx !== grouped.labels.length - 1) return null;
            return (
              <text
                key={`${label}-${idx}`}
                x={xFor(idx)}
                y={height - 14}
                fill="var(--wb-meta)"
                fontSize={12}
                textAnchor="middle"
              >
                {label.length > 14 ? `${label.slice(0, 13)}…` : label}
              </text>
            );
          })}
          {grouped.series.map(([name, pts], seriesIdx) => {
            if (hiddenSeries.includes(name) || !pts.length) return null;
            const color = SERIES_COLORS[seriesIdx % SERIES_COLORS.length];
            const ordered = [...pts].sort((a, b) => a.index - b.index);
            const pathD = ordered.map((pt, i) => `${i === 0 ? "M" : "L"} ${xFor(pt.index)} ${yFor(pt.value)}`).join(" ");
            const areaD = view.kind === "area"
              ? `${pathD} L ${xFor(ordered[ordered.length - 1].index)} ${baselineY} L ${xFor(ordered[0].index)} ${baselineY} Z`
              : "";
            return (
              <g key={name} data-series={name}>
                {view.kind === "area" ? (
                  <path d={areaD} fill={`url(#${gradPrefix}-area-${seriesIdx})`} />
                ) : null}
                <path d={pathD} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
                {ordered.map((pt, ptIdx) => {
                  const cx = xFor(pt.index);
                  const cy = yFor(pt.value);
                  const isActive = hovered?.series === name && hovered.label === pt.label && hovered.value === pt.value;
                  return (
                    <circle
                      key={`${pt.label}-${ptIdx}`}
                      cx={cx}
                      cy={cy}
                      r={isActive ? 5.5 : 3.5}
                      fill="var(--wb-panel)"
                      stroke={color}
                      strokeWidth={2}
                      tabIndex={0}
                      role="button"
                      aria-label={`${name}: ${pt.label} = ${number.format(pt.value)}`}
                      onMouseEnter={() => setHovered({ series: name, label: pt.label, value: pt.value, color })}
                      onMouseLeave={() => setHovered(null)}
                      onFocus={() => setHovered({ series: name, label: pt.label, value: pt.value, color })}
                      onBlur={() => setHovered(null)}
                    />
                  );
                })}
              </g>
            );
          })}
        </svg>
        <div className="wb-chart-tooltip" role="status" aria-live="polite">
          {hovered ? (
            <>
              <span className="wb-chart-swatch" style={{ background: hovered.color }} aria-hidden="true" />
              <strong>{hovered.label}</strong>
              {grouped.series.length > 1 ? <span>{hovered.series}</span> : null}
              <output>{number.format(hovered.value)}</output>
            </>
          ) : (
            <span className="wb-artifact-muted">{text.chartHoverHint}</span>
          )}
        </div>
      </div>
    </div>
  );
}

export function InteractiveScatterChart({
  view,
  text,
  locale,
}: {
  view: ScatterView;
  text: ArtifactText;
  locale: Locale;
}) {
  const number = useMemo(() => new Intl.NumberFormat(locale, { maximumFractionDigits: 4 }), [locale]);
  const [hiddenSeries, setHiddenSeries] = useState<string[]>([]);
  const [hovered, setHovered] = useState<{ label: string; series: string; x: number; y: number; color: string } | null>(null);

  const seriesNames = useMemo(() => {
    const names = new Set<string>();
    for (const pt of view.points) names.add(pt.series ?? view.title);
    return [...names];
  }, [view.points, view.title]);

  if (!view.points.length) return <p className="wb-artifact-muted">{text.emptyData}</p>;

  const visiblePoints = view.points.filter((pt) => !hiddenSeries.includes(pt.series ?? view.title));
  const xs = visiblePoints.map((pt) => pt.x);
  const ys = visiblePoints.map((pt) => pt.y);
  const xAxis = computeTicks(xs.length ? Math.min(...xs) : 0, xs.length ? Math.max(...xs) : 1, 4);
  const yAxis = computeTicks(ys.length ? Math.min(...ys) : 0, ys.length ? Math.max(...ys) : 1, 4);

  const width = 560;
  const height = 228;
  const pad = { top: 18, right: 20, bottom: 38, left: 54 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const xSpan = Math.max(1e-9, xAxis.max - xAxis.min);
  const ySpan = Math.max(1e-9, yAxis.max - yAxis.min);
  const xFor = (val: number) => pad.left + ((val - xAxis.min) / xSpan) * plotW;
  const yFor = (val: number) => pad.top + plotH - ((val - yAxis.min) / ySpan) * plotH;

  const toggleSeries = (name: string) => {
    setHiddenSeries((prev) => prev.includes(name) ? prev.filter((item) => item !== name) : [...prev, name]);
  };

  return (
    <div className="wb-chart-card" data-chart-kind="scatter">
      {seriesNames.length > 1 ? (
        <div className="wb-chart-legend" role="group" aria-label={text.chartLegend}>
          {seriesNames.map((name, index) => {
            const color = SERIES_COLORS[index % SERIES_COLORS.length];
            const hidden = hiddenSeries.includes(name);
            return (
              <button
                key={name}
                type="button"
                className="wb-chart-legend-item"
                aria-pressed={!hidden}
                data-hidden={hidden}
                onClick={() => toggleSeries(name)}
              >
                <span className="wb-chart-swatch" style={{ background: color }} aria-hidden="true" />
                <span>{name}</span>
              </button>
            );
          })}
        </div>
      ) : null}
      <div className="wb-chart-stage">
        <svg viewBox={`0 0 ${width} ${height}`} className="wb-chart-svg" role="img" aria-label={view.title}>
          {yAxis.ticks.map((tick) => {
            const y = yFor(tick);
            return (
              <g key={`y-${tick}`}>
                <line x1={pad.left} y1={y} x2={width - pad.right} y2={y} stroke="var(--wb-border)" strokeDasharray="3 3" strokeWidth={1} />
                <text x={pad.left - 8} y={y} fill="var(--wb-meta)" fontSize={12} textAnchor="end" dominantBaseline="central">
                  {number.format(tick)}
                </text>
              </g>
            );
          })}
          {xAxis.ticks.map((tick) => {
            const x = xFor(tick);
            return (
              <g key={`x-${tick}`}>
                <line x1={x} y1={pad.top} x2={x} y2={pad.top + plotH} stroke="var(--wb-border)" strokeDasharray="3 3" strokeWidth={1} />
                <text x={x} y={height - 14} fill="var(--wb-meta)" fontSize={12} textAnchor="middle">
                  {number.format(tick)}
                </text>
              </g>
            );
          })}
          {hovered ? (
            <g aria-hidden="true">
              <line x1={xFor(hovered.x)} y1={pad.top} x2={xFor(hovered.x)} y2={pad.top + plotH} stroke="var(--wb-accent)" strokeDasharray="2 2" strokeWidth={1} />
              <line x1={pad.left} y1={yFor(hovered.y)} x2={width - pad.right} y2={yFor(hovered.y)} stroke="var(--wb-accent)" strokeDasharray="2 2" strokeWidth={1} />
            </g>
          ) : null}
          {visiblePoints.map((pt, idx) => {
            const series = pt.series ?? view.title;
            const color = SERIES_COLORS[Math.max(0, seriesNames.indexOf(series)) % SERIES_COLORS.length];
            const label = pt.label ?? `#${idx + 1}`;
            const active = hovered?.x === pt.x && hovered?.y === pt.y && hovered?.label === label;
            return (
              <circle
                key={`${label}-${idx}`}
                cx={xFor(pt.x)}
                cy={yFor(pt.y)}
                r={active ? 6.5 : 4.5}
                fill={color}
                fillOpacity={0.85}
                stroke="var(--wb-panel)"
                strokeWidth={1.5}
                tabIndex={0}
                role="button"
                aria-label={`${label}: (${number.format(pt.x)}, ${number.format(pt.y)})`}
                onMouseEnter={() => setHovered({ label, series, x: pt.x, y: pt.y, color })}
                onMouseLeave={() => setHovered(null)}
                onFocus={() => setHovered({ label, series, x: pt.x, y: pt.y, color })}
                onBlur={() => setHovered(null)}
              />
            );
          })}
        </svg>
        <div className="wb-chart-tooltip" role="status" aria-live="polite">
          {hovered ? (
            <>
              <span className="wb-chart-swatch" style={{ background: hovered.color }} aria-hidden="true" />
              <strong>{hovered.label}</strong>
              {seriesNames.length > 1 ? <span>{hovered.series}</span> : null}
              <output>({number.format(hovered.x)}, {number.format(hovered.y)})</output>
            </>
          ) : (
            <span className="wb-artifact-muted">{text.chartHoverHint}</span>
          )}
        </div>
      </div>
    </div>
  );
}
