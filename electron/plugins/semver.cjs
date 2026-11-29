"use strict";

// A small, strict semver subset for plugin manifests: versions are x.y.z with an optional
// pre-release tag, and hostVersion ranges use the npm grammar people already know
// (">=1.9.0 <2.0.0", "^1.9.0", "~1.9.2", "1.x", "*", alternatives joined with "||").

const VERSION = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

function parseVersion(text) {
  if (typeof text !== "string" || text.length > 64) return undefined;
  const match = VERSION.exec(text.trim());
  if (!match) return undefined;
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]), pre: match[4] ? match[4].split(".") : [] };
}

function comparePre(left, right) {
  if (!left.length || !right.length) return left.length ? -1 : right.length ? 1 : 0;
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    if (left[index] === undefined) return -1;
    if (right[index] === undefined) return 1;
    const a = /^\d+$/.test(left[index]) ? Number(left[index]) : left[index];
    const b = /^\d+$/.test(right[index]) ? Number(right[index]) : right[index];
    if (a === b) continue;
    if (typeof a === "number" && typeof b !== "number") return -1;
    if (typeof b === "number" && typeof a !== "number") return 1;
    return a < b ? -1 : 1;
  }
  return 0;
}

function compare(left, right) {
  for (const key of ["major", "minor", "patch"]) if (left[key] !== right[key]) return left[key] < right[key] ? -1 : 1;
  return comparePre(left.pre, right.pre);
}

// A partial version ("1", "1.9", "1.x") as the lowest version it names plus how many parts it fixed.
function partial(text) {
  const match = /^(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?(?:-([0-9A-Za-z.-]+))?$/.exec(text);
  if (!match) return undefined;
  const parts = [match[1], match[2], match[3]];
  let fixed = 0;
  for (const part of parts) {
    if (part === undefined || /^[xX*]$/.test(part)) break;
    fixed++;
  }
  const value = parts.map((part, index) => index < fixed ? Number(part) : 0);
  return { version: { major: value[0], minor: value[1], patch: value[2], pre: fixed === 3 && match[4] ? match[4].split(".") : [] }, fixed };
}

const bump = (version, part) => part === 0 ? { major: version.major + 1, minor: 0, patch: 0, pre: ["0"] }
  : part === 1 ? { major: version.major, minor: version.minor + 1, patch: 0, pre: ["0"] }
    : { major: version.major, minor: version.minor, patch: version.patch + 1, pre: ["0"] };

// One comparator set ("a b c" all must hold) as a list of [operator, version] tests.
function comparators(set) {
  const tokens = set.trim().replace(/(>=|<=|>|<|=|\^|~)\s+/g, "$1").split(/\s+/).filter(Boolean);
  if (!tokens.length) return [];
  const tests = [];
  for (const token of tokens) {
    const match = /^(>=|<=|>|<|=|\^|~)?(.+)$/.exec(token);
    const operator = match?.[1] ?? "";
    if (token === "*" || /^[xX]$/.test(token)) continue;
    const parsed = match && partial(match[2]);
    if (!parsed) return undefined;
    const { version, fixed } = parsed;
    if (operator === "^") {
      const part = version.major > 0 || fixed < 2 ? 0 : version.minor > 0 || fixed < 3 ? 1 : 2;
      tests.push([">=", version], ["<", bump(version, part)]);
    } else if (operator === "~") {
      tests.push([">=", version], ["<", bump(version, fixed < 2 ? 0 : 1)]);
    } else if (fixed < 3 && (operator === "" || operator === "=")) {
      if (fixed === 0) continue;
      tests.push([">=", version], ["<", bump(version, fixed - 1)]);
    } else if (fixed < 3 && operator === ">") {
      tests.push([">=", bump(version, fixed - 1)]);
    } else if (fixed < 3 && operator === "<=") {
      tests.push(["<", bump(version, fixed - 1)]);
    } else {
      tests.push([operator || "=", version]);
    }
  }
  return tests;
}

function holds([operator, bound], version) {
  const order = compare(version, bound);
  return operator === ">=" ? order >= 0 : operator === ">" ? order > 0 : operator === "<=" ? order <= 0
    : operator === "<" ? order < 0 : order === 0;
}

/** True when `range` is a range this host understands. */
function validRange(range) {
  if (typeof range !== "string" || !range.trim() || range.length > 128) return false;
  return range.split("||").every((set) => comparators(set) !== undefined);
}

/** True when `version` satisfies `range`. Pre-release app builds are compared by their release numbers. */
function satisfies(version, range) {
  const parsed = parseVersion(version);
  if (!parsed || !validRange(range)) return false;
  const release = { ...parsed, pre: [] };
  return range.split("||").some((set) => comparators(set).every((test) => holds(test, release)));
}

module.exports = { parseVersion, compare, validRange, satisfies };
