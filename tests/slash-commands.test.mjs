import assert from "node:assert/strict";
import test from "node:test";
import {
  builtinSlashCommands,
  flattenSlashSections,
  piSlashCommands,
  preferredSlashIndex,
  SLASH_COPY,
  SLASH_GROUP_ORDER,
  slashDraftAfter,
  slashQuery,
  slashSections,
} from "../src/slashCommands.ts";

const noop = () => {};
const everything = {
  new: noop, fork: noop, rewind: noop, compact: noop, btw: true, "grill-me": true, plan: true, swarm: true, "run-workflow": true,
  mission: noop, changes: noop, terminal: noop, usage: noop, model: noop, settings: noop,
};

test("the menu opens only while the whole draft is one slash token", () => {
  assert.equal(slashQuery("/"), "");
  assert.equal(slashQuery("/rew"), "rew");
  assert.equal(slashQuery("/run-workflow"), "run-workflow");
  assert.equal(slashQuery("/btw why"), null, "arguments close the menu");
  assert.equal(slashQuery(" /rewind"), null);
  assert.equal(slashQuery("path/to"), null);
  assert.equal(slashQuery("//"), null);
  assert.equal(slashQuery("/a\nb"), null);
});

test("commands are grouped by function in a fixed order with exact and prefix matches first", () => {
  const commands = [...builtinSlashCommands("en", everything),
    ...piSlashCommands([{ name: "review-pr", description: "Review a pull request", source: "prompt" }, { name: "skill:tdd", source: "skill" }])];
  const sections = slashSections(commands, "");
  assert.deepEqual(sections.map((section) => section.group), [...SLASH_GROUP_ORDER]);
  assert.deepEqual(sections[0].commands.map((command) => command.name), ["new", "fork", "rewind", "compact"]);
  const flat = flattenSlashSections(sections);
  assert.equal(new Set(flat.map((command) => command.id)).size, flat.length, "option ids are unique");

  const re = flattenSlashSections(slashSections(commands, "re"));
  assert.equal(re[0].name, "rewind", "session prefix match");
  assert(re.some((command) => command.name === "review-pr"), "extension prefix match");
  assert(!re.some((command) => command.name === "terminal"));

  const branch = flattenSlashSections(slashSections(commands, "branch"));
  assert.equal(branch[0].name, "fork", "aliases match");
  assert.equal(preferredSlashIndex(branch, "branch"), 0);

  const tdd = flattenSlashSections(slashSections(commands, "tdd"));
  assert.deepEqual(tdd.map((command) => command.name), ["skill:tdd"], "segments after ':' match");

  const exact = flattenSlashSections(slashSections(commands, "plan"));
  assert.equal(exact[preferredSlashIndex(exact, "plan")].name, "plan");
  assert.deepEqual(flattenSlashSections(slashSections(commands, "zzz")), []);
});

test("only commands with an available handler are registered", () => {
  const limited = builtinSlashCommands("zh", { rewind: noop, btw: true, plan: false, usage: undefined });
  assert.deepEqual(limited.map((command) => command.name), ["rewind", "btw"]);
  assert.equal(limited[0].description, "将代码或对话回退到之前的检查点");
  assert.equal(limited[1].argumentHint, "<问题>");
  assert.equal(builtinSlashCommands("en", { fork: true }).length, 0, "a run command needs a function");
  assert.equal(builtinSlashCommands("en", { btw: noop }).length, 0, "an insert command needs its send path");
});

test("insert commands keep a typed argument slot; run commands clear the draft", () => {
  const [btw] = builtinSlashCommands("en", { btw: true });
  const [rewind] = builtinSlashCommands("en", { rewind: noop });
  assert.equal(slashDraftAfter(btw), "/btw ");
  assert.equal(slashDraftAfter(rewind), "");
  assert.equal(slashQuery(slashDraftAfter(btw)), null, "the menu closes after completion");
});

test("built-in names shadow Pi runtime commands and invalid runtime names are ignored", () => {
  const commands = [...builtinSlashCommands("en", { compact: noop }),
    ...piSlashCommands([{ name: "compact", description: "extension compact" }, { name: "has space" }, { name: "a/b" }, { name: "ok" }])];
  const flat = flattenSlashSections(slashSections(commands, ""));
  assert.deepEqual(flat.map((command) => command.id), ["builtin-compact", "pi-ok"]);
});

test("every group and source label is bilingual", () => {
  for (const locale of ["en", "zh"]) {
    for (const group of SLASH_GROUP_ORDER) assert(SLASH_COPY[locale].groups[group]);
    for (const key of ["menu", "empty", "hint"]) assert(SLASH_COPY[locale][key]);
  }
  const en = builtinSlashCommands("en", everything);
  const zh = builtinSlashCommands("zh", everything);
  assert.equal(en.length, 15);
  assert.equal(zh.length, en.length);
  zh.forEach((command, index) => {
    assert.notEqual(command.description, en[index].description, command.name);
    assert.match(command.description, /[一-鿿]/u, command.name);
  });
});
