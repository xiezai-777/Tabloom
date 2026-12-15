const test = require("node:test"),
  assert = require("node:assert/strict");
const { triggers } = require("../src/trigger");
const wait = require("node:timers/promises").setTimeout;
test("opening triggers once, native callbacks absorb debounce, rapid edits coalesce", async () => {
  const doc = { version: 1 },
    editor = { document: doc, selection: { isEmpty: true } };
  let open,
    edit,
    calls = 0;
  const events = triggers(
    {
      window: {
        activeTextEditor: editor,
        onDidChangeActiveTextEditor: (fn) => (open = fn),
      },
      workspace: {
        getConfiguration: () => ({ get: () => true }),
        onDidChangeTextDocument: (fn) => (edit = fn),
      },
      commands: {
        executeCommand: () => {
          calls++;
          assert(events.consume(doc).forcing);
        },
      },
    },
    [],
    () => true,
    () => 30,
  );
  open(editor);
  await wait(60);
  assert.equal(calls, 1);
  const change = () => {
    doc.version++;
    edit({ document: doc, contentChanges: [{}] });
  };
  change();
  await wait(12);
  assert(events.consume(doc).elapsed >= 9);
  await wait(50);
  assert.equal(calls, 1);
  change();
  change();
  change();
  await wait(60);
  assert.equal(calls, 2);
});
test("comment delimiters in quotes, CSS selectors, block comments and escapes", () => {
  const { cursorKind } = require("../src/cursor");
  for (const [s, l, k] of [
    ['"https://x" // note', "javascript", "comment"],
    ["#hero", "css", "code"],
    ["/* todo\n * hello", "css", "comment"],
    ["<!-- todo", "html", "comment"],
    ["// don't", "javascript", "comment"],
    ["x = 'a\\'b", "python", "string"],
    ['x = "hello"', "python", "code"],
  ])
    assert.equal(cursorKind(s, l), k);
});

test("opening at file start or whitespace skips fallback, editing still triggers", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const doc = {
    version: 1,
    lineAt: (line) => ({ text: line ? "  " : "hello" }),
  };
  const active = { line: 0, character: 0 };
  const editor = { document: doc, selection: { active, isEmpty: true } };
  let calls = 0;
  const events = triggers(
    {
      window: { activeTextEditor: editor },
      workspace: { getConfiguration: () => ({ get: () => true }) },
      commands: { executeCommand: () => calls++ },
    },
    [],
    () => true,
    () => 10,
  );
  events.schedule(editor, true);
  t.mock.timers.tick(10);
  active.line = 1;
  events.schedule(editor, true);
  t.mock.timers.tick(10);
  assert.equal(calls, 0);
  events.schedule(editor);
  t.mock.timers.tick(10);
  assert.equal(calls, 1);
});
