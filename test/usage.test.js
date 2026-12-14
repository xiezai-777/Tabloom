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

for (const action of ["native", "gap", "mismatch", "cancel"]) {
  test("IntelliSense filtered first partial: " + action, async (t) => {
    const { streamingProvider } = require("../src/inline");
    const u = usage(),
      p = { id: "demo" },
      commands = {};
    const pos = { line: 0, character: 1 };
    const doc = {
      version: 1,
      offsetAt: (x) => x.character,
      positionAt: () => pos,
      getText: () => "c",
    };
    let send,
      inserted = "",
      hidden,
      clock = 1000;
    t.mock.method(Date, "now", () => clock);
    const gap = new Promise((r) => (hidden = r));
    const editor = {
      document: doc,
      selection: { active: pos, isEmpty: true },
      selections: [{}],
      async edit(fn) {
        fn({ insert: (_, s) => (inserted += s) });
        doc.version++;
        return true;
      },
    };
    const v = {
      window: { activeTextEditor: editor },
      workspace: {},
      commands: {
        registerCommand: (id, fn) => (commands[id] = fn),
        async executeCommand(id) {
          if (id.endsWith(".hide")) hidden();
        },
      },
      Range: class {},
      InlineCompletionItem: class {
        constructor(s) {
          this.insertText = s;
        }
      },
    };
    const provider = streamingProvider(
      v,
      [],
      async (d, x, c, ctrl, emit) => {
        send = emit;
        emit("o");
        await new Promise((r) => (ctrl.signal.onabort = r));
        return [];
      },
      { consume: () => ({ elapsed: 120 }), clear() {}, log() {} },
      {},
      () => u.start(p),
    );
    t.after(() => provider.cancel());
    const ctx = {
      triggerKind: 1,
      selectedCompletionInfo: {
        text: "console",
        range: { start: { line: 0, character: 0 }, end: pos },
      },
    };
    const ask = () =>
      provider.provideInlineCompletionItems(doc, pos, ctx, {
        onCancellationRequested: () => ({ dispose() {} }),
      });
    assert.deepEqual(await ask(), []);
    clock += 45;
    if (action === "cancel") provider.cancel();
    send(action === "mismatch" ? "other" : "onsole.log()");
    if (action === "cancel" || action === "mismatch") {
      if (action === "mismatch") assert.deepEqual(await ask(), []);
      assert.equal(u.snapshot(p).ready, 0);
      assert.equal(u.snapshot(p).accepted, 0);
      return;
    }
    const [item] = await ask();
    assert.equal(item.insertText, "console.log()");
    clock += 5;
    await ask();
    if (action === "gap") {
      send("onsole.log();");
      await gap;
      await commands["tabloom.acceptRefreshing"]();
      assert.equal(inserted, "onsole.log()");
    }
    for (let i = 0; i < 2; i++)
      await commands[item.command.command](...item.command.arguments);
    assert.deepEqual(u.snapshot(p), {
      ready: 1,
      accepted: 1,
      chars: 12,
      calls: 0,
      p50: 165,
      p95: 165,
    });
  });
}
test("local seven-day rollup isolates routes, pools samples and expires anonymously", async (t) => {
  let saved;
  const store = { get: () => saved, update: (_, x) => (saved = x) };
  const { history } = require("../src/history");
  const p = {
    id: "privateID",
    model: "main-model",
    fastModel: "fast-model",
    key: "secret",
    url: "https://private.example/path",
  };
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 0, 1, 12) });
  let h = history(store);
  const record = (fast, ms, accepted, profile = p) => {
    const job = usage(h).start(profile);
    job.route(fast, "auto");
    job.request();
    job.ready(ms);
    if (accepted) job.accept("private text");
  };
  record(false, 51, true);
  assert.equal(saved, undefined);
  h.configure(true);
  record(false, 12, true);
  await h.dispose();
  assert.doesNotMatch(JSON.stringify(saved), /private|secret|main-model|https/);
  h = history(store);
  h.configure(true);
  t.after(() => h.dispose());
  assert.equal(h.summary(p)[0].chars, 12);
  t.mock.timers.tick(86400000);
  for (const n of [100, 200, 300]) record(false, n, false);
  record(true, 700, true);
  record(true, 710, true, { ...p, id: "other" });
  const [main, fast] = h.summary(p);
  assert.deepEqual(
    [main.accepted, main.ready, main.p50, main.p95, main.calls],
    [1, 4, 100, 300, 4],
  );
  assert.equal(fast.model, p.fastModel);
  assert.equal(fast.ready, 1);
  await h.clear("other");
  assert.deepEqual(h.summary({ ...p, id: "other" }), []);
  t.mock.timers.tick(6 * 86400000);
  assert.equal(h.summary(p)[0].ready, 3);
  await h.configure(false);
  assert.equal(saved, undefined);
  h.configure(true);
  record(true, 90, true);
  await h.clear();
  assert.equal(saved, undefined);
});
