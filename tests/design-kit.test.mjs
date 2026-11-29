import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import postcss from "postcss";

/*
 * The control kit's guard rails (docs/DESIGN_SYSTEM.md):
 *  1. switch-track and keycap rules live in src/design/controls.css and nowhere else;
 *  2. no stylesheet uses a font weight other than 400 or 600, a backdrop filter, a letter-spacing other than 0,
 *     or a font size under 12 px.
 * An exception needs an entry in EXCEPTIONS with the reason. Keep the list short: it is a list of debts, not a switch.
 */

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SRC = path.join(root, "src");
const KIT = "src/design/controls.css";

/**
 * file: repo-relative path with forward slashes. selector: a substring of the rule's selector, or "*" for the file.
 * rule: which check the exception covers ("weight", "blur", "spacing", "size", "kit").
 */
const EXCEPTIONS = [
  // Art themes paint a scenic backdrop behind the shell; the blur is the picture, not chrome.
  // (None today: the list is empty on purpose.)
];

const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true })
  .flatMap((entry) => entry.isDirectory() ? walk(path.join(dir, entry.name)) : entry.name.endsWith(".css") ? [path.join(dir, entry.name)] : []);
const files = walk(SRC).map((file) => ({ file, rel: path.relative(root, file).split(path.sep).join("/") }));

const excepted = (rel, selector, rule) => EXCEPTIONS.some((item) => item.rule === rule && item.file === rel && (item.selector === "*" || selector.includes(item.selector)));

/** Every declaration with the rule it sits in, comments stripped by the parser. */
function declarations(rel) {
  const found = [];
  const css = postcss.parse(fs.readFileSync(path.join(root, rel), "utf8"));
  css.walkRules((rule) => {
    rule.walkDecls((decl) => { if (decl.parent === rule) found.push({ selector: rule.selector, prop: decl.prop.toLowerCase(), value: decl.value.trim(), line: decl.source?.start?.line ?? 0 }); });
  });
  return found;
}

const ALLOWED_WEIGHT = /^(400|600|normal|inherit|initial|unset|var\(--wb-weight-(regular|strong)\))$/;

/** The size token of a `font` shorthand ("600 13px/1.4 …"), in px, or undefined when there is none. */
const shorthandSize = (value) => {
  const match = value.match(/(?:^|\s)(\d+(?:\.\d+)?)px(?:\/|\s|$)/);
  return match ? Number(match[1]) : undefined;
};
const shorthandWeight = (value) => value.match(/(?:^|\s)(\d{3})(?=\s)/)?.[1];

test("only the kit defines switch tracks and keycaps", () => {
  const owned = /\.wb-switch|\.wb-keycap(?![\w-])|\.pl-switch(?!-label)|\.cz-switch|\[role=["']?switch|(?:^|[\s>+~,(])kbd\b/;
  const offenders = [];
  for (const { rel } of files) {
    if (rel === KIT) continue;
    for (const { selector, line } of declarations(rel)) {
      if (selector.split(",").some((part) => owned.test(part.trim())) && !excepted(rel, selector, "kit")) offenders.push(`${rel}:${line} ${selector.replace(/\s+/g, " ")}`);
    }
  }
  assert.deepEqual([...new Set(offenders)], [], "move the rule into src/design/controls.css or use the kit class");
  const kit = fs.readFileSync(path.join(root, KIT), "utf8");
  for (const needle of [".wb-switch", ".wb-keycap", ".wb-btn", ".wb-tab", ".wb-segmented", ".wb-badge", ".wb-menu-item", ".wb-row", ".wb-selectable"]) {
    assert.ok(kit.includes(needle), `${KIT} defines ${needle}`);
  }
});

test("no stylesheet uses a weight other than 400 or 600", () => {
  const offenders = [];
  for (const { rel } of files) {
    for (const { selector, prop, value, line } of declarations(rel)) {
      const weight = prop === "font-weight" ? value : prop === "font" ? shorthandWeight(value) : undefined;
      if (weight !== undefined && !ALLOWED_WEIGHT.test(weight) && !excepted(rel, selector, "weight")) offenders.push(`${rel}:${line} ${prop}: ${value}`);
    }
  }
  assert.deepEqual(offenders, []);
});

test("no stylesheet blurs the backdrop or adds letter-spacing", () => {
  const offenders = [];
  for (const { rel } of files) {
    for (const { selector, prop, value, line } of declarations(rel)) {
      if (/^(-webkit-)?backdrop-filter$/.test(prop) && !/^none$/.test(value) && !excepted(rel, selector, "blur")) offenders.push(`${rel}:${line} ${prop}: ${value}`);
      if (prop === "letter-spacing" && !/^(0|0px|normal|inherit|initial|unset)$/.test(value) && !excepted(rel, selector, "spacing")) offenders.push(`${rel}:${line} ${prop}: ${value}`);
    }
  }
  assert.deepEqual(offenders, []);
});

test("no stylesheet sets a font size under 12 px", () => {
  const offenders = [];
  for (const { rel } of files) {
    for (const { selector, prop, value, line } of declarations(rel)) {
      const size = prop === "font-size" ? (/^\d+(?:\.\d+)?px$/.test(value) ? Number.parseFloat(value) : undefined) : prop === "font" ? shorthandSize(value) : undefined;
      if (size !== undefined && size < 12 && !excepted(rel, selector, "size")) offenders.push(`${rel}:${line} ${prop}: ${value}`);
    }
  }
  assert.deepEqual(offenders, []);
});

const walkTsx = (dir) => fs.readdirSync(dir, { withFileTypes: true })
  .flatMap((entry) => entry.isDirectory() ? walkTsx(path.join(dir, entry.name)) : /\.tsx$/.test(entry.name) ? [path.join(dir, entry.name)] : []);

test("keycaps and switches are rendered only by the kit components", () => {
  const offenders = [];
  for (const file of walkTsx(SRC)) {
    const rel = path.relative(root, file).split(path.sep).join("/");
    const source = fs.readFileSync(file, "utf8");
    if (/<kbd[\s>]/.test(source) && rel !== "src/design/Keycaps.tsx") offenders.push(`${rel}: <kbd> outside Keycaps`);
    if (/role=["']switch["']/.test(source) && rel !== "src/settings/controls/Switch.tsx") offenders.push(`${rel}: role="switch" outside Switch`);
    if (/className=["'][^"']*wb-switch/.test(source) && rel !== "src/settings/controls/Switch.tsx") offenders.push(`${rel}: .wb-switch outside Switch`);
  }
  assert.deepEqual(offenders, []);
});

test("the exception list only names files and rules that exist", () => {
  for (const item of EXCEPTIONS) {
    assert.ok(files.some(({ rel }) => rel === item.file), `${item.file} exists`);
    assert.ok(["weight", "blur", "spacing", "size", "kit"].includes(item.rule), `${item.rule} is a known rule`);
    assert.ok(item.reason?.length > 10, `${item.file} says why`);
  }
});
