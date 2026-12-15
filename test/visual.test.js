"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { visuals, latencyColor } = require("../src/visual");

test("latency bands include 800 and 1500 in yellow", () => {
  assert.deepEqual([799, 800, 1500, 1501].map(latencyColor), [
    "charts.green",
    "charts.yellow",
    "charts.yellow",
    "charts.red",
  ]);
});

function fixture(t) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const settings = { visualEffects: true },
    types = [],
    shown = new Map();
  const document = { version: 1 };
  const editor = {
    document,
    setDecorations(type, ranges) {
      if (ranges.length) shown.set(type, ranges[0]);
      else shown.delete(type);
    },
  };
  const events = {};
  const window = {
    activeTextEditor: editor,
    createTextEditorDecorationType(o) {
      types.push(o);
      return o;
    },
    onDidChangeActiveTextEditor(fn) {
      events.switch = fn;
    },
    onDidChangeTextEditorSelection(fn) {
      events.cursor = () => fn({ textEditor: editor });
    },
  };
  const workspace = {
    getConfiguration: () => ({ get: (key) => settings[key] }),
    onDidChangeTextDocument(fn) {
      events.type = () => fn({ document, contentChanges: [{}] });
    },
    onDidCloseTextDocument(fn) {
      events.close = () => fn(document);
    },
  };
  const fx = visuals(
    { window, workspace, DecorationRangeBehavior: { ClosedClosed: 1 } },
    [],
  );
  return { fx, types, shown, editor, events, settings };
}

test("one reusable background fades over 760 ms and a newer insertion owns its timer", (t) => {
  const { fx, types, shown, editor } = fixture(t);
  const cancelOld = fx.flash(editor, {});
  t.mock.timers.tick(100);
  const range = {};
  fx.flash(editor, range);
  cancelOld();
  for (const type of types) {
    t.mock.timers.tick(189);
    assert.deepEqual([...shown], [[type, range]]);
    t.mock.timers.tick(1);
  }
  assert.equal(shown.size, 0);
  assert.equal(types.length, 4);
});

test("typing, moving, switching, closing and disabling remove highlights immediately", (t) => {
  const { fx, shown, editor, events, settings } = fixture(t);
  for (const event of Object.values(events)) {
    fx.flash(editor, {});
    assert.equal(shown.size, 1);
    event();
    assert.equal(shown.size, 0);
    t.mock.timers.tick(800);
    assert.equal(shown.size, 0);
  }
  fx.flash(editor, {});
  editor.document.version++;
  t.mock.timers.tick(190);
  assert.equal(shown.size, 0);
  for (const config of [
    { visualEffects: false },
    { visualEffects: true, reduceMotion: "on" },
  ]) {
    Object.assign(settings, config);
    fx.configure();
    fx.flash(editor, {});
    assert.equal(shown.size, 0);
  }
});

test("auto follows system motion changes while explicit preferences win", (t) => {
  const { fx, settings, editor, shown } = fixture(t);
  settings.reduceMotion = "auto";
  fx.configure();
  fx.flash(editor, {});
  assert.equal(shown.size, 1);
  fx.systemMotion(true);
  assert.equal(shown.size, 0);
  assert.equal(fx.motion, false);
  fx.systemMotion(false);
  assert.equal(fx.motion, true);
  settings.reduceMotion = "off";
  fx.configure();
  fx.systemMotion(true);
  assert.equal(fx.motion, true);
  settings.reduceMotion = "on";
  fx.configure();
  fx.systemMotion(false);
  assert.equal(fx.motion, false);
});
