"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { usage } = require("../src/usage");
test("one snapshot per suggestion, no double counts on streaming, connection isolation", () => {
  const u = usage(),
    p = { id: "a", model: "q" };
  const first = u.start(p);
  first.request();
  first.ready(150);
  first.ready(200);
  first.accept("ok");
  first.accept("late");
  u.start(p).ready(320);
  assert.deepEqual(u.snapshot(p), {
    calls: 1,
    ready: 2,
    accepted: 1,
    chars: 2,
    p50: 150,
    p95: 320,
  });
  assert.equal(u.snapshot({ ...p, model: "x" }).ready, 0);
  u.clear();
  assert.equal(u.snapshot(p).ready, 0);
});
test("native accept is counted even if the edit event has not arrived", async () => {
  const { streamingProvider } = require("../src/inline");
  const commands = {},
    u = usage(),
    profile = { id: "p" },
    v = {
      window: {},
      workspace: {},
      commands: {
        registerCommand: (id, fn) => (commands[id] = fn),
        executeCommand: async () => {},
      },
    };
  const provider = streamingProvider(
    v,
    [],
    async () => [{ insertText: "abc" }],
    undefined,
    {},
    () => u.start(profile),
  );
  const [item] = await provider.provideInlineCompletionItems(
    { version: 1, offsetAt: () => 0 },
    { character: 1 },
    {},
    { onCancellationRequested: () => ({ dispose() {} }) },
  );
  await commands[item.command.command](...item.command.arguments);
  assert.equal(u.snapshot(profile).accepted, 1);
});
