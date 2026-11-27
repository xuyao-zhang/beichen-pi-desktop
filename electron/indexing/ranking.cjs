"use strict";

function fuzzyScore(target, needle) {
  if (!needle) return 1;
  const label = target.label.toLowerCase();
  const path = target.match.toLowerCase();
  if (label === needle) return 1200;
  if (label.startsWith(needle)) return 1050 - Math.min(120, label.length - needle.length);
  const atLabel = label.indexOf(needle);
  if (atLabel >= 0) return 850 - Math.min(120, atLabel);
  const atPath = path.indexOf(needle);
  if (atPath >= 0) return 675 - Math.min(140, atPath);
  let start = -1;
  let previous = -1;
  let gap = 0;
  for (const letter of needle) {
    const next = path.indexOf(letter, previous + 1);
    if (next < 0) return 0;
    if (start < 0) start = next;
    else gap += next - previous - 1;
    previous = next;
  }
  return Math.max(1, 475 - Math.min(120, start) - Math.min(240, gap * 3));
}

function rank(candidates, needle, allowed, limit) {
  const results = [];
  for (const target of candidates) {
    if (!allowed.has(target.item.kind)) continue;
    const score = fuzzyScore(target, needle);
    if (score) results.push({ score, item: target.item, length: target.match.length });
  }
  results.sort((a, b) => b.score - a.score || a.length - b.length || a.item.label.localeCompare(b.item.label));
  return results.slice(0, limit).map(({ item }) => item);
}

module.exports = { rank };
