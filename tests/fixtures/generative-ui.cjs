"use strict";

// An interactive debug artifact as a /generative_ui answer would publish it.
// One route carries an HTML payload: it must only ever render as text.
const PAYLOAD = "<img src=x onerror=\"window.__generativePwned=1\">";

const debugArtifact = {
  controls: [
    { id: "threshold", label: "Latency budget (ms)", kind: "slider", min: 0, max: 400, step: 50, initial: 200 },
    { id: "region", label: "Region", kind: "select", options: ["eu", "us"], initial: "eu" },
    { id: "cached", label: "Cached only", kind: "toggle", initial: false },
  ],
  datasets: [{ id: "requests", columns: [
    { id: "route", label: "Route", type: "string" }, { id: "region", label: "Region", type: "string" },
    { id: "latency", label: "Latency", type: "number" }, { id: "cached", label: "Cached", type: "boolean" },
  ], rows: [
    ["/api/items", "eu", 120, true], ["/api/items", "us", 310, false], ["/api/users", "eu", 90, true],
    ["/api/users", "us", 260, false], [PAYLOAD, "eu", 380, false],
  ] }],
  views: [
    { id: "within", title: "Requests within budget", kind: "metric", datasetId: "requests",
      filter: { controlId: "threshold", columnId: "latency", op: "lte" }, aggregate: "count" },
    { id: "by-region", title: "Requests in region", kind: "table", datasetId: "requests",
      filter: { controlId: "region", columnId: "region", op: "eq" } },
    { id: "latency", title: "Latency by route", kind: "bar", datasetId: "requests",
      filter: { controlId: "cached", columnId: "cached", op: "eq" }, valueColumn: "latency", labelColumn: "route" },
  ],
};

module.exports = { debugArtifact, PAYLOAD };
