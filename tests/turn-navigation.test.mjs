import assert from "node:assert/strict";
import test from "node:test";
import { adjacentTurn, turnKey } from "../src/turnNavigation.ts";

test("bracket keys move between user turns from the reading position", () => {
  const turns = [0, 4, 9, 15];
  assert.equal(adjacentTurn(turns, { index: 5, offset: 0 }, "next"), 9);
  assert.equal(adjacentTurn(turns, { index: 9, offset: 0 }, "next"), 15, "a turn at the top is already current");
  assert.equal(adjacentTurn(turns, { index: 15, offset: 40 }, "next"), undefined, "nothing after the last turn");
  assert.equal(adjacentTurn(turns, { index: 9, offset: 0 }, "previous"), 4);
  assert.equal(adjacentTurn(turns, { index: 9, offset: 120 }, "previous"), 9, "scrolled into a turn goes back to its start");
  assert.equal(adjacentTurn(turns, { index: 7, offset: 30 }, "previous"), 4);
  assert.equal(adjacentTurn(turns, { index: 0, offset: 2 }, "previous"), undefined);
  assert.equal(adjacentTurn(turns, undefined, "next"), 0);
  assert.equal(adjacentTurn(turns, undefined, "previous"), 15);
  assert.equal(adjacentTurn([], { index: 3, offset: 0 }, "next"), undefined);
});

test("turn keys stay out of text entry and modified chords", () => {
  const press = (key, modifiers = {}) => ({ key, ctrlKey: false, metaKey: false, altKey: false, ...modifiers });
  const element = (selector) => ({ closest: (query) => query.split(",").some((part) => part.trim() === selector) ? {} : null, isContentEditable: false });
  assert.equal(turnKey(press("["), null), "previous");
  assert.equal(turnKey(press("]"), element("button")), "next");
  assert.equal(turnKey(press("]"), element("textarea")), undefined, "typing a bracket in the composer stays text");
  assert.equal(turnKey(press("["), element("input")), undefined);
  assert.equal(turnKey(press("["), element(".xterm")), undefined, "the terminal keeps its brackets");
  assert.equal(turnKey(press("[", { ctrlKey: true }), null), undefined);
  assert.equal(turnKey(press("[", { ctrlKey: true, altKey: true, altGraph: true }), null), "previous", "AltGr layouts type brackets with Ctrl+Alt");
  assert.equal(turnKey(press("a"), null), undefined);
});
