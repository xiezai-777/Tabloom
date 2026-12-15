"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { build, complete } = require("../src/api");
const {
  profileOf,
  publicInfo,
  measurements,
  listModels,
} = require("../src/services");
const { streamingProvider, recentCompletions } = require("../src/inline");
const { readFileSync } = require("node:fs");
const { setTimeout: wait } = require("node:timers/promises");
const ctx = { prefix: "return ", suffix: ";", language: "javascript" };
const opt = { maxLines: 2, timeout: 2, maxTokens: 96, stream: true };
const input = {
  protocol: "chat",
  base: "https://example.org/v1",
  auth: "Bearer",
  key: "dummy",
  mode: "fim",
  model: "demo",
};
async function server(t, handler) {
  const srv = http.createServer(handler);
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    srv.closeAllConnections();
    srv.close();
  });
  return "http://127.0.0.1:" + srv.address().port;
}
test("all three FIM presets produce the correct URL, models path and native body", () => {
  const presets = readFileSync(
    require.resolve("../media/panel.html"),
    "utf8",
  ).match(/<button [^>]*data-mode="fim"[^>]*>/g);
  assert.equal(presets.length, 3);
  const expected = [
    ["https://api.deepseek.com/beta/completions", "/models", "deepseek-flash"],
    [
      "https://api.mistral.ai/v1/fim/completions",
      "/v1/models",
      "codestral-latest",
    ],
    [
      "https://api.siliconflow.cn/v1/completions",
      "/v1/models",
      "Qwen/Qwen3-Coder-30B-A3B-Instruct",
    ],
  ];
  presets.forEach((html, i) => {
    const d = Object.fromEntries(
      [...html.matchAll(/data-(\w+)="([^"]+)"/g)].map((m) => [m[1], m[2]]),
    );
    const p = profileOf({ ...input, ...d, modelsPath: d.list });
    assert.deepEqual(
      [p.url, new URL(p.modelsUrl).pathname, p.model],
      expected[i],
    );
    assert.deepEqual(
      JSON.parse(
        build(
          p,
          { ...opt, stream: false },
          { ...ctx, related: ["unused"], style: {} },
        ).body,
      ),
      {
        model: p.model,
        prompt: "return ",
        suffix: ";",
        temperature: 0,
        max_tokens: 96,
        stop: ["\n\n"],
      },
    );
    const pub = publicInfo(p);
    assert(!pub.key);
    assert.equal(profileOf({ ...pub, key: "" }, p).url, p.url);
    const chat = profileOf({ ...pub, mode: "chat", key: "" }, p);
    assert(chat.url.endsWith("/chat/completions"));
    assert(!chat.url.includes("/fim/"));
    assert.equal(chat.key, input.key);
    assert.equal(
      JSON.parse(build(chat, opt, ctx).body).messages[0].role,
      "system",
    );
  });
});
test("custom full paths, prefix wire format and migration from legacy exact/base modes", () => {
  const p = profileOf({
    ...input,
    addressMode: "exact",
    base: "https://example.org/generate",
    modelsPath: "/list",
  });
  assert.equal(p.url, "https://example.org/generate");
  const prefix = profileOf({ ...input, fim: "prefix" });
  assert.equal(prefix.url, input.base + "/chat/completions");
  const b = JSON.parse(build(prefix, opt, ctx).body);
  assert.equal(b.prefix, ctx.prefix);
  assert.equal(b.suffix, ctx.suffix);
  assert(!b.prompt);
  for (const mode of ["exact", "base"]) {
    const old = { ...p, mode, fim: false, addressMode: undefined };
    assert.equal(publicInfo(old).addressMode, mode);
    assert.equal(publicInfo(old).mode, "chat");
  }
  assert.equal(
    publicInfo({ ...p, protocol: "ollama", mode: "base", fim: true }).mode,
    "fim",
  );
});
test("default budget and bounded cursor context for both modes", () => {
  const props = require("../package.json").contributes.configuration.properties;
  assert.deepEqual(
    ["delay", "maxTokens", "prefix", "suffix"].map(
      (k) => props["tabloom." + k].default,
    ),
    [150, 96, 4000, 1000],
  );
  for (const mode of ["fim", "chat"]) {
    const p = profileOf({ ...input, mode });
    const body = JSON.parse(
      build(p, opt, {
        prefix: "secret" + "x".repeat(4000),
        suffix: "y".repeat(1000) + "secret",
      }).body,
    );
    assert(!JSON.stringify(body).includes("secret"));
    assert.deepEqual(body.stop, ["\n\n"]);
  }
});
test("FIM models, SSE choices.text, JSON and Codestral variants stop at blank line", async (t) => {
  let count = 0;
  const base = await server(t, async (req, res) => {
    assert.equal(req.headers.authorization, "Bearer dummy");
    if (req.method === "GET")
      return res.end(JSON.stringify({ data: [{ id: "demo" }] }));
    assert.equal(req.url, "/v1/fim/completions");
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    assert.equal(body.prompt, ctx.prefix);
    assert.equal(body.suffix, ctx.suffix);
    const variant = count++;
    if (!body.stream)
      return res.end(
        JSON.stringify({
          choices: [
            variant === 0 ? { text: "sum;" } : { message: { content: "sum;" } },
          ],
        }),
      );
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const text of ["su", "m;\n", "\nleaked"])
      res.write(
        "data: " +
          JSON.stringify({
            choices: [variant === 2 ? { text } : { delta: { content: text } }],
          }) +
          "\n\n",
      );
  });
  const p = profileOf({ ...input, base: base + "/v1/fim" });
  assert.deepEqual(await listModels(p), ["demo"]);
  for (const stream of [false, false, true, true]) {
    const seen = [];
    assert.equal(
      await complete(
        p,
        { ...opt, stream, onPartial: (x) => seen.push(x) },
        ctx,
        new AbortController(),
      ),
      "sum",
    );
    if (stream) assert.equal(seen[0], "su");
  }
});
test("FIM 400 and 404 preserve diagnostics and suggest switching, no silent retries", async (t) => {
  let n = 0;
  const base = await server(t, (_, res) =>
    res.writeHead([400, 404, 401][n++]).end("private"),
  );
  for (const status of [400, 404, 401])
    await assert.rejects(
      complete(profileOf({ ...input, base }), opt, ctx, new AbortController()),
      (e) => {
        assert(e.message.includes("HTTP " + status));
        assert(!e.message.includes("private"));
        assert.equal(
          e.message.includes("该服务商可能不支持 FIM，可切换 Chat 模式"),
          status !== 401,
        );
        return true;
      },
    );
  assert.equal(n, 3);
});
test("statistics separate Chat and FIM even on one URL", async (t) => {
  const base = await server(t, (_, res) =>
    res.end('{"choices":[{"text":"ok"}]}'),
  );
  const m = measurements();
  for (const mode of ["chat", "fim", "fim"])
    await m.run(
      profileOf({ ...input, mode, base, addressMode: "exact" }),
      opt,
      ctx,
      new AbortController(),
    );
  assert.match(m.compare()[0], /FIM · 2 次 · 首字 \d+/);
  assert.match(m.compare()[1], /Chat · 1 次/);
});
test("50-entry LRU keyed by 500/200 cursor characters, isolated by document and route", () => {
  const cache = recentCompletions(),
    doc = { fileName: "a.js", languageId: "javascript" };
  const key = (i, d = doc, f = false) =>
    cache.key(d, f, "x".repeat(500) + i, "y".repeat(200));
  for (let i = 0; i < 50; i++) cache.put(key(i), { doc, texts: [String(i)] });
  assert.deepEqual(
    cache.get(
      cache.key(doc, false, "z" + "x".repeat(499) + "0", "y".repeat(200) + "z"),
    ).texts,
    ["0"],
  );
  cache.put(key(50), { doc, texts: ["50"] });
  assert(!cache.get(key(1)));
  assert(cache.get(key(0)));
  assert(!cache.get(key(0, doc, true)));
  assert(!cache.get(key(0, { ...doc, fileName: "b.js" })));
  cache.close(doc);
  assert(!cache.get(key(0)));
});
function editor(produce, triggers) {
  const doc = { version: 1, offsetAt: (x) => x };
  const events = {},
    shown = [];
  const v = {
    workspace: { onDidChangeTextDocument: (fn) => (events.edit = fn) },
    window: {
      activeTextEditor: { document: doc, selection: { active: 7 } },
      onDidChangeTextEditorSelection: (fn) => (events.move = fn),
    },
    commands: {
      executeCommand: async (id) => {
        if (id === "editor.action.inlineSuggest.hide") return;
        assert.equal(id, "editor.action.inlineSuggest.trigger");
        shown.push(await ask());
      },
    },
    InlineCompletionItem: class {
      constructor(text) {
        this.insertText = text;
      }
    },
    Range: class {},
  };
  const provider = streamingProvider(v, [], produce, triggers);
  async function ask() {
    return (
      await provider.provideInlineCompletionItems(
        doc,
        7,
        {},
        { onCancellationRequested: () => ({ dispose() {} }) },
      )
    )[0]?.insertText;
  }
  return {
    ask,
    suspend: provider.suspend,
    shown,
    edit() {
      doc.version++;
      events.edit({ document: doc });
    },
    move() {
      v.window.activeTextEditor.selection.active++;
      events.move();
    },
  };
}
test("first token is returned before EOF; snapshots reuse the same request", async () => {
  let finish,
    emit,
    calls = 0;
  const e = editor(async (d, p, c, ctrl, send) => {
    calls++;
    emit = send;
    send("a");
    return new Promise((r) => (finish = r));
  });
  assert.equal(await e.ask(), "a");
  emit("a +");
  emit("a + b");
  await wait(220);
  assert.deepEqual(e.shown, ["a + b"]);
  finish([{ insertText: "a + b + c" }]);
  await wait(90);
  assert.deepEqual(e.shown, ["a + b", "a + b + c"]);
  assert.equal(calls, 1);
});
for (const action of ["edit", "move"])
  test(
    "cancel on " + action + " before a pending snapshot can render",
    async () => {
      let ctrl, emit, finish;
      const e = editor(async (d, p, c, controller, send) => {
        ctrl = controller;
        emit = send;
        send("a");
        return new Promise((r) => (finish = r));
      });
      assert.equal(await e.ask(), "a");
      emit("ab");
      e[action]();
      assert(ctrl.signal.aborted);
      emit("stale");
      finish([{ insertText: "stale" }]);
      await wait(90);
      assert.deepEqual(e.shown, []);
    },
  );

test("new OpenAI connections default to FIM, existing chat connections stay in chat", () => {
  const data = { ...input, mode: undefined };
  assert.equal(profileOf(data).mode, "fim");
  const old = profileOf({ ...input, mode: "base" });
  assert.equal(profileOf(data, old).mode, "chat");
});

for (const finished of [false, true])
  test(
    "one Tab commits only the presented snapshot " +
      (finished ? "after EOF" : "during generation"),
    async () => {
      const doc = { version: 1, offsetAt: (x) => x, positionAt: (x) => x };
      let text = "",
        changed,
        accept,
        send,
        ctrl,
        finish;
      const editor = {
        document: doc,
        selection: { active: 0 },
        edit: (fn) =>
          fn({
            insert: (pos, tail) => {
              assert.equal(pos, text.length);
              text += tail;
            },
          }),
      };
      const v = {
        workspace: { onDidChangeTextDocument: (fn) => (changed = fn) },
        window: { activeTextEditor: editor },
        commands: {
          registerCommand: (id, fn) => (accept = fn),
          executeCommand: async () => {},
        },
        InlineCompletionItem: class {
          constructor(t) {
            this.insertText = t;
          }
        },
        Range: class {},
      };
      const provider = streamingProvider(
        v,
        [],
        async (d, p, c, controller, emit) => {
          ctrl = controller;
          send = emit;
          emit("fib");
          return new Promise((resolve) => {
            finish = resolve;
            ctrl.signal.onabort = () => resolve([]);
          });
        },
      );
      const [first] = await provider.provideInlineCompletionItems(
        doc,
        0,
        {},
        { onCancellationRequested: () => ({ dispose() {} }) },
      );
      send("fibonacci(n)");
      if (finished) {
        finish([{ insertText: "fibonacci(n)" }]);
        await wait(15);
      }
      text = first.insertText;
      doc.version++;
      changed({
        document: doc,
        contentChanges: [{ text, rangeOffset: 0, rangeLength: 0 }],
      });
      await accept(...first.command.arguments);
      if (!finished) assert(ctrl.signal.aborted);
      assert.equal(text, "fib");
      send("late");
      assert.equal(text, "fib");
    },
  );

for (const route of ["native", "refresh gap"]) {
  test(
    "Tab commits once without a follow-up request via " + route,
    async () => {
      const commands = {};
      const doc = { version: 1, offsetAt: (x) => x, positionAt: (x) => x };
      let calls = 0,
        text = "",
        send,
        changed,
        controller,
        hidden,
        tabCount = 0;
      const hiding = new Promise((resolve) => (hidden = resolve));
      const editor = {
        document: doc,
        selection: { active: 0, isEmpty: true },
        selections: [{}],
        async edit(fn) {
          fn({
            insert: (at, value) => {
              assert.equal(at, text.length);
              text += value;
              doc.version++;
              editor.selection.active = text.length;
              changed({
                document: doc,
                contentChanges: [
                  { text: value, rangeOffset: at, rangeLength: 0 },
                ],
              });
            },
          });
          return true;
        },
      };
      const v = {
        window: { activeTextEditor: editor },
        workspace: { onDidChangeTextDocument: (fn) => (changed = fn) },
        commands: {
          registerCommand: (id, fn) => (commands[id] = fn),
          executeCommand: async (id) => {
            if (id === "editor.action.inlineSuggest.hide") hidden();
            if (id === "tab") tabCount++;
          },
        },
        InlineCompletionItem: class {
          constructor(t) {
            this.insertText = t;
          }
        },
        Range: class {
          constructor(start, end) {
            this.span = [start, end];
          }
        },
      };
      const flashes = [];
      const provider = streamingProvider(
        v,
        [],
        async (d, p, c, ctrl, emit) => {
          calls++;
          if (calls > 1) return [];
          controller = ctrl;
          send = emit;
          emit("fib");
          return new Promise(
            (resolve) => (ctrl.signal.onabort = () => resolve([])),
          );
        },
        undefined,
        { motion: true, flash: (_, range) => flashes.push(range.span) },
      );
      const ask = (triggerKind = 1) =>
        provider.provideInlineCompletionItems(
          doc,
          text.length,
          { triggerKind },
          { onCancellationRequested: () => ({ dispose() {} }) },
        );
      const [first] = await ask();
      if (route === "native") {
        await editor.edit((edit) => edit.insert(0, first.insertText));
        await commands[first.command.command](...first.command.arguments);
        assert.equal(text, "fib");
      } else {
        send("fibonacci(n)");
        await hiding;
        await commands["tabloom.acceptRefreshing"]();
        assert.equal(text, "fib");
      }
      assert.deepEqual(flashes, [[0, text.length]]);
      assert(controller.signal.aborted);
      assert.deepEqual(await ask(), []);
      assert.equal(calls, 1);
      await commands["tabloom.acceptRefreshing"]();
      assert.equal(tabCount, 1);
      await ask(0);
      assert.equal(calls, 2);
      await editor.edit((edit) => edit.insert(text.length, " + "));
      await ask();
      assert.equal(calls, 3);
    },
  );
}
test("column zero gives visible indented ghosts Tab priority only at that position", async () => {
  const doc = { version: 1, offsetAt: (p) => p.character },
    selection = { active: { character: 0 } },
    events = [],
    window = {
      activeTextEditor: { document: doc, selection },
      onDidChangeTextEditorSelection: (fn) => (window.move = fn),
    };
  const provider = streamingProvider(
    {
      window,
      workspace: { onDidChangeTextDocument: (fn) => (window.edit = fn) },
      commands: { executeCommand: (...args) => events.push(args) },
    },
    [],
    async () => [{ insertText: "    hello()" }],
  );
  await provider.provideInlineCompletionItems(
    doc,
    selection.active,
    {},
    { onCancellationRequested: () => ({ dispose() {} }) },
  );
  window.edit({ document: doc, contentChanges: [] });
  assert.equal(events.length, 1);
  selection.active = { character: 1 };
  window.move();
  assert.deepEqual(
    events,
    [true, false].map((x) => ["setContext", "tabloom.leading", x]),
  );
  const binding = require("../package.json").contributes.keybindings.find((b) =>
    b.when?.includes("tabloom.leading"),
  );
  assert.equal(binding.command, "editor.action.inlineSuggest.commit");
  assert.match(binding.when, /&& inlineSuggestionVisible/);
});

test("cached candidate highlights the actual CRLF insertion without a second edit", async () => {
  const commands = {},
    flashes = [],
    feedback = [];
  let change;
  const doc = { version: 2, eol: 2, offsetAt: (x) => x, positionAt: (x) => x };
  const editor = { document: doc, selection: { active: 5 } };
  const v = {
    window: { activeTextEditor: editor },
    workspace: {
      onDidChangeTextDocument: (fn) => {
        change = fn;
      },
    },
    commands: {
      registerCommand: (id, fn) => {
        commands[id] = fn;
      },
      executeCommand: (...args) => feedback.push(args),
    },
    Range: class {
      constructor(a, b) {
        this.span = [a, b];
      }
    },
  };
  const provider = streamingProvider(
    v,
    [],
    async () => [
      { insertText: "other" },
      {
        insertText: "a\nb",
        command: { command: "tabloom.accepted", arguments: ["id"] },
      },
    ],
    undefined,
    {
      motion: true,
      flash: (_, r) => {
        flashes.push(r.span);
      },
    },
  );
  const [, item] = await provider.provideInlineCompletionItems(
    doc,
    5,
    {},
    { onCancellationRequested: () => ({ dispose() {} }) },
  );
  doc.version++;
  change({
    document: doc,
    contentChanges: [{ rangeOffset: 5, rangeLength: 0, text: "a\r\nb" }],
  });
  await commands[item.command.command](...item.command.arguments);
  assert.deepEqual(flashes, [[5, 9]]);
  assert.deepEqual(feedback, [["tabloom.accepted", "id"]]);
});

for (const finalText of ["100", "revised"])
  test(
    "100 changes in 400 ms coalesce and EOF flushes " + finalText,
    async (t) => {
      t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
      let emit, finish;
      const e = editor((d, p, c, ctrl, send) => {
        emit = send;
        send("first");
        return new Promise((resolve) => (finish = resolve));
      });
      const tick = async (ms) => {
        t.mock.timers.tick(ms);
        await new Promise((resolve) => setImmediate(resolve));
      };
      assert.equal(await e.ask(), "first");
      for (let i = 1; i <= 100; i++) {
        emit(String(i));
        await tick(4);
      }
      assert.equal(e.shown.length, 2);
      assert.notEqual(e.shown.at(-1), "100");
      finish([{ insertText: finalText }]);
      await Promise.resolve();
      await tick(0);
      assert.equal(e.shown.at(-1), finalText);
      await tick(200);
      assert.equal(e.shown.length, 3);
    },
  );

test("multi-line streams throttle refreshes to avoid layout flicker and cool down after IPC", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
  let emit, finish;
  const e = editor((d, p, c, ctrl, send) => {
    emit = send;
    send("line1");
    return new Promise((resolve) => (finish = resolve));
  });
  const tick = async (ms) => {
    t.mock.timers.tick(ms);
    await new Promise((resolve) => setImmediate(resolve));
  };
  assert.equal(await e.ask(), "line1");
  // Token #2 arrives immediately after initial display: must not strobe at 0 ms.
  emit("line1\nline2");
  await tick(100);
  assert.deepEqual(e.shown, []);
  // Streaming many multi-line chunks over 450 ms stays quiet until 500 ms cooldown.
  for (let i = 3; i <= 20; i++) {
    emit(`line1\nline2\nchunk${i}`);
    await tick(15);
  }
  assert.deepEqual(e.shown, []);
  // Crossing 500 ms delivers one calm multi-line update.
  await tick(150);
  assert.equal(e.shown.length, 1);
  assert.equal(e.shown[0], "line1\nline2\nchunk20");
  // EOF always flushes the final multi-line result immediately.
  finish([{ insertText: "line1\nline2\nfinal" }]);
  await Promise.resolve();
  await tick(0);
  assert.deepEqual(e.shown, ["line1\nline2\nchunk20", "line1\nline2\nfinal"]);
});

test("preview aborts a live stream and excludes cached snapshots until dismissed", async () => {
  let blocked = false,
    signal,
    emit,
    finish,
    calls = 0;
  const e = editor(
    async (doc, pos, ctx, ctrl, send) => {
      calls++;
      if (calls > 1) return [{ insertText: "fresh" }];
      signal = ctrl.signal;
      emit = send;
      send("old");
      return new Promise((resolve) => {
        finish = resolve;
      });
    },
    { blocked: () => blocked, consume: () => ({}) },
  );
  assert.equal(await e.ask(), "old");
  emit("queued");
  blocked = true;
  e.suspend();
  assert(signal.aborted);
  emit("late");
  finish([{ insertText: "late" }]);
  assert.equal(await e.ask(), undefined);
  await wait(75);
  assert.deepEqual(e.shown, []);
  assert.equal(calls, 1);
  blocked = false;
  assert.equal(await e.ask(), "fresh");
});
