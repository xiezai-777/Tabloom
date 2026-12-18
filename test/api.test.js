const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { build, clean, complete, endpoint } = require("../src/api");
const options = {
  maxTokens: 128,
  maxLines: 3,
  timeout: 3,
  reasoning: "low",
  stream: true,
};
const ctx = { prefix: "return ", suffix: ";", language: "javascript" };
async function server(t, handler) {
  const s = http.createServer(handler);
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  t.after(() => {
    s.closeAllConnections();
    s.close();
  });
  return "http://127.0.0.1:" + s.address().port;
}
const protocols = {
  responses: [
    { type: "response.output_text.delta", delta: "你好;" },
    {
      output: [
        { type: "message", content: [{ type: "output_text", text: "你好;" }] },
      ],
    },
  ],
  chat: [
    { choices: [{ delta: { content: "你好;" } }] },
    { choices: [{ message: { content: "你好;" } }] },
  ],
  messages: [
    {
      type: "content_block_delta",
      delta: { type: "text_delta", text: "你好;" },
    },
    { content: [{ type: "text", text: "你好;" }] },
  ],
};
for (const [protocol, parts] of Object.entries(protocols))
  for (const stream of [true, false]) {
    test(protocol + (stream ? " SSE" : " JSON"), async (t) => {
      let reqBody, headers;
      const base = await server(t, async (req, res) => {
        headers = req.headers;
        let b = "";
        for await (const chunk of req) b += chunk;
        reqBody = JSON.parse(b);
        if (!stream) return res.end(JSON.stringify(parts[1]));
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
        });
        const data = Buffer.from(
          ": ping\r\n\r\nevent: delta\r\ndata: " +
            JSON.stringify(parts[0]) +
            "\r\n\r\ndata: [DONE]\r\n\r\n",
        );
        const i = data.indexOf("你") + 1;
        res.write(data.subarray(0, i));
        setTimeout(() => res.end(data.subarray(i)), 5);
      });
      const p = {
        protocol,
        url: endpoint(base, protocol),
        model: "custom",
        key: "fake",
        auth: protocol === "messages" ? "x-api-key" : "Bearer",
      };
      const result = await complete(
        p,
        { ...options, stream },
        ctx,
        new AbortController(),
      );
      assert.equal(result, "你好");
      assert.equal(reqBody.model, "custom");
      assert.equal(reqBody.stream, stream);
      assert.deepEqual(
        JSON.parse(reqBody.input || reqBody.messages.at(-1).content),
        ctx,
      );
      if (protocol === "messages") {
        assert.equal(headers["x-api-key"], "fake");
        assert.equal(headers["anthropic-version"], "2023-06-01");
        assert.equal(reqBody.max_tokens, 128);
      } else {
        assert.equal(headers.authorization, "Bearer fake");
        assert.equal(
          reqBody.reasoning?.effort || reqBody.reasoning_effort,
          "low",
        );
        assert.equal(
          reqBody.max_output_tokens || reqBody.max_completion_tokens,
          128,
        );
      }
    });
  }
test("base and custom URLs", () => {
  assert.equal(
    endpoint("https://example.org/gw/v1/", "chat"),
    "https://example.org/gw/v1/chat/completions",
  );
  assert.equal(
    endpoint("https://example.org/route?q=1", "responses"),
    "https://example.org/route?q=1",
  );
  assert.equal(
    endpoint("https://example.org", "messages"),
    "https://example.org/v1/messages",
  );
  assert.throws(() => endpoint("http://example.org", "chat"));
  assert.throws(() => endpoint("https://user:pass@example.org", "responses"));
});
test("code fences, indentation, duplicate suffix and line limit", () => {
  assert.equal(
    clean("\x60\x60\x60js\nreturn foo;\n\x60\x60\x60", ctx, 2),
    "foo",
  );
  assert.equal(
    clean("    foo\n    bar", { prefix: "    ", suffix: "" }, 1),
    "foo",
  );
  assert.equal(clean("x);", { prefix: "call(", suffix: ");" }, 1), "x");
});
test("cancel and early stream stop", async (t) => {
  const url = await server(t, (req, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write(
      'data: {"type":"response.output_text.delta","delta":"ok\\n"}\n\n',
    );
  });
  const p = { url, protocol: "responses", model: "demo" };
  assert.equal(
    await complete(p, { ...options, maxLines: 1 }, ctx, new AbortController()),
    "ok",
  );
  const c = new AbortController();
  setTimeout(() => c.abort(), 40);
  await assert.rejects(complete(p, options, ctx, c), { name: "AbortError" });
});
test("HTTP and stream errors never echo server body", async (t) => {
  let mode = 0;
  const url = await server(t, (req, res) => {
    if (!mode++) return res.writeHead(401).end("sensitive");
    res
      .writeHead(200, { "Content-Type": "text/event-stream" })
      .end('data: {"error":"sensitive"}\n\n');
  });
  for (const pattern of [/401/, /供应商/])
    await assert.rejects(
      complete({ url, protocol: "chat" }, options, ctx, new AbortController()),
      (e) => pattern.test(e.message) && !e.message.includes("sensitive"),
    );
});
test("legacy chat gateway uses per-connection compatibility mode", () => {
  const b = JSON.parse(
    build(
      { protocol: "chat", compat: true },
      { ...options, legacyTokens: true, reasoning: "default" },
      ctx,
    ).body,
  );
  assert.equal(b.max_tokens, 128);
  assert.ok(!b.reasoning_effort);
  // The removed global legacyTokens switch is ignored without compat.
  const plain = JSON.parse(
    build({ protocol: "chat" }, { ...options, legacyTokens: true }, ctx).body,
  );
  assert.equal(plain.max_tokens, undefined);
  assert.equal(plain.max_completion_tokens, 128);
});
async function fixture(t, outputs, protocol = "responses", initial, env) {
  const called = [];
  let dashboard, status, nextEdit;
  let requests = 0,
    provider,
    stored = initial;
  const url = await server(t, (req, res) => {
    requests++;
    if (typeof outputs === "function") return outputs(req, res, requests);
    res.end(
      JSON.stringify({ output_text: outputs?.[requests - 1] || "a + b;" }),
    );
  });
  const settings = Object.fromEntries(
    Object.entries(
      require("../package.json").contributes.configuration.properties,
    ).map(([k, value]) => [k.split(".")[1], value.default]),
  );
  settings.delay = 10;
  const commands = {};
  const inputs = [
    url + (protocol === "fim" ? "/v1" : "/v1/responses"),
    "demo",
    "fake",
  ];
  const vscode = {
    env,
    commands: {
      registerCommand: (id, fn) => {
        commands[id] = fn;
      },
      executeCommand: (id) => called.push(id),
    },
    languages: {
      registerInlineCompletionItemProvider: (_, p) => {
        provider = p;
      },
    },
    workspace: {
      isTrusted: true,
      onDidCloseTextDocument() {},
      onDidChangeTextDocument: (fn) => {
        called.push(fn);
      },
      getConfiguration: () => ({ get: (k) => settings[k] }),
      onDidChangeConfiguration: () => {},
    },
    ThemeColor: class {
      constructor(id) {
        this.id = id;
      }
    },
    DecorationRangeBehavior: { ClosedClosed: 1 },
    window: {
      createTextEditorDecorationType: () => ({}),
      onDidChangeActiveTextEditor() {},
      onDidChangeTextEditorSelection() {},
      createStatusBarItem: (_, priority) =>
        priority === 51 ? (status = { show() {} }) : { show() {}, hide() {} },
      showQuickPick: async (list) =>
        list.find((x) => x.id === protocol) || list[0],
      showInputBox: async () => inputs.shift(),
      showWarningMessage: async (text, action) => {
        if (text === "连接数据损坏，已重置") {
          called.push(text);
          return action;
        }
        return true;
      },
      showInformationMessage: async () => undefined,
    },
    StatusBarAlignment: { Right: 1 },
    InlineCompletionTriggerKind: { Automatic: 1 },
    Range: class {
      constructor(start, end) {
        this.start = start;
        this.end = end;
      }
    },
    InlineCompletionItem: class {
      constructor(insertText, range) {
        this.insertText = insertText;
        this.range = range;
      }
    },
  };
  const source = require("node:fs").readFileSync(
    require.resolve("../src/extension"),
    "utf8",
  );
  const mod = {};
  new Function("module", "require", source)(mod, (id) =>
    id === "vscode"
      ? vscode
      : id === "./panel"
        ? {
            dashboard: (api) => {
              dashboard = api;
              return { update() {}, open() {} };
            },
          }
        : id === "./next"
          ? {
              installNext: ({ run }) => {
                nextEdit = run;
                return () => {};
              },
            }
          : id.startsWith(".")
            ? require("node:module").createRequire(
                require.resolve("../src/extension"),
              )(id)
            : require(id),
  );
  await mod.exports.activate({
    subscriptions: [],
    secrets: {
      get: () => stored,
      store: (_, s) => (stored = s),
      delete: () => {
        stored = undefined;
        called.push("cleared");
      },
      onDidChange: () => {},
    },
    globalState: { get: () => false, update: () => {} },
  });
  const doc = {
    languageId: "javascript",
    fileName: "a.js",
    version: 1,
    positionAt: (i) => i,
    offsetAt: (i) => i,
    getText: (r) => "return ;".slice(r.start, r.end),
  };
  const ask = () =>
    provider.provideInlineCompletionItems(
      doc,
      7,
      { triggerKind: 1 },
      { onCancellationRequested: () => ({ dispose() {} }) },
    );
  assert.deepEqual(await ask(), []);
  await commands["tabloom.setup"]();
  assert.equal(JSON.parse(stored).profiles[0].model, "demo");
  return {
    doc,
    dashboard,
    nextEdit,
    provider,
    vscode,
    commands,
    ask,
    settings,
    called,
    status,
    get requests() {
      return requests;
    },
  };
}
test("partial typing reuse, single candidate, no prefetch and editor commands", async (t) => {
  const fx = await fixture(t, ["a + b;", " + c;", " + d;", " + e;"]);
  const { doc, provider, vscode, commands, settings, called } = fx;
  vscode.window.activeTextEditor = { document: doc };
  const query = (offset, triggerKind = 1) =>
    provider.provideInlineCompletionItems(
      doc,
      offset,
      { triggerKind },
      { onCancellationRequested: () => ({ dispose() {} }) },
    );
  // Removed settings left in an old settings.json are ignored.
  settings.prefetch = true;
  settings.candidates = 3;
  assert.equal((await query(7))[0].insertText, "a + b");
  await new Promise((r) => setTimeout(r, 680));
  assert.equal(fx.requests, 1);
  doc.version++;
  doc.getText = (r) => "return a;".slice(r.start, r.end);
  assert.equal((await query(8))[0].insertText, " + b");
  assert.equal(fx.requests, 1);
  doc.version++;
  doc.getText = (r) => "return a + b;".slice(r.start, r.end);
  assert.equal((await query(12))[0].insertText, " + c");
  assert.equal(fx.requests, 2);
  assert.equal((await query(12, 0)).length, 1);
  assert.equal(fx.requests, 2);
  for (const action of ["acceptNextWord", "acceptNextLine"])
    await commands["tabloom." + action]();
  assert.equal(called.at(-1), "editor.action.inlineSuggest.acceptNextLine");
  assert.equal(commands["tabloom.showNext"], undefined);
  assert.equal(commands["tabloom.forget"], undefined);
});
test("VS Code adapter: setup, debounce, insertion, cache, exclusion, stale edit and pause", async (t) => {
  const fx = await fixture(t);
  const { doc, ask, commands } = fx;
  const [first, next] = await Promise.all([ask(), ask()]);
  assert.deepEqual(first, []);
  assert.equal(next[0].insertText, "a + b");
  assert.equal(next[0].range.start, 7);
  await ask();
  assert.equal(fx.requests, 1);
  doc.fileName = ".env.local";
  assert.deepEqual(await ask(), []);
  doc.fileName = "file.js";
  doc.version++;
  const pending = ask();
  doc.version++;
  assert.deepEqual(await pending, []);
  await commands["tabloom.toggle"]();
  assert.deepEqual(await ask(), []);
  assert.equal(fx.requests, 1);
});
test("timeout is reported", async (t) => {
  const url = await server(t, () => {});
  await assert.rejects(
    complete(
      { url, protocol: "responses" },
      { ...options, timeout: 0.08 },
      ctx,
      new AbortController(),
    ),
    /超时/,
  );
});

const python = {
  language: "python",
  prefix: "def quicksort(arr):",
  suffix: "",
};
test("Python function bodies start on a fresh line exactly once", () => {
  const body = "    if not arr:\n        return []";
  for (const raw of [
    body,
    "\n" + body,
    python.prefix + "\r\n" + body,
    "```python\n" + body + "\n```",
  ])
    assert.equal(clean(raw, python, 2), "\n" + body);
  assert.equal(clean("if not arr:\n    return []", python, 2), "\n" + body);
  assert.equal(clean("return []", python, 1), "\n    return []");
});
test("Python nested methods preserve relative indentation and project style", () => {
  const method = {
    ...python,
    prefix: "class A:\n    async def f(self) -> int:",
  };
  assert.equal(
    clean("    if x:\n        return x", method, 2),
    "\n        if x:\n            return x",
  );
  assert.equal(clean("        return x", method, 1), "\n        return x");
  assert.equal(
    clean("return x", { ...python, style: { indent: "2 spaces" } }, 1),
    "\n  return x",
  );
  assert.equal(
    clean("return x", { ...python, style: { indent: "tabs" } }, 1),
    "\n\treturn x",
  );
});
test("Python inline continuations and existing cursor indentation stay intact", () => {
  for (const [prefix, raw, expected] of [
    ["return f", "ibonacci(n)", "ibonacci(n)"],
    ["x = lambda n:", " n + 1", " n + 1"],
    ["def f():\n    ", "    pass", "pass"],
  ])
    assert.equal(clean(raw, { ...python, prefix }, 1), expected);
  assert.equal(clean(" x", { ...python, suffix: " pass" }, 1), " x");
  assert.equal(clean(" x", { ...python, language: "javascript" }, 1), " x");
});
test("Python streaming line budget excludes the leading line break", async (t) => {
  const url = await server(t, (req, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    for (const delta of ["\n", "    return []\n", "    pass\n"])
      res.write(
        "data: " +
          JSON.stringify({ type: "response.output_text.delta", delta }) +
          "\n\n",
      );
  });
  assert.equal(
    await complete(
      { url, protocol: "responses", model: "demo" },
      { ...options, maxLines: 1 },
      python,
      new AbortController(),
    ),
    "\n    return []",
  );
});
test("Python bodies with only the first line trimmed keep subsequent indentation", () => {
  const body = "pivot = arr[0]\n    if pivot:\n        return arr";
  assert.equal(clean(body, python, 3), "\n    " + body);
});
test("one-line streaming skips echoed comments and declarations before stopping", async (t) => {
  const url = await server(t, (req, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    for (const delta of [
      "// 加一\n",
      "function inc(n) {\n",
      "  return n + 1;\n",
    ])
      res.write(
        "data: " +
          JSON.stringify({ type: "response.output_text.delta", delta }) +
          "\n\n",
      );
  });
  const context = {
    language: "javascript",
    prefix: "// 加一\nfunction inc(n) {\n  ",
    suffix: "\n}",
  };
  assert.equal(
    await complete(
      { url, protocol: "responses", model: "demo" },
      { ...options, maxLines: 1 },
      context,
      new AbortController(),
    ),
    "return n + 1;",
  );
});
test("VS Code FIM: first token before EOF, coalesced refresh and immediate cache on revisit", async (t) => {
  let release;
  const fx = await fixture(
    t,
    async (req, res) => {
      assert.equal(req.url, "/v1/completions");
      let raw = "";
      for await (const part of req) raw += part;
      const body = JSON.parse(raw);
      assert.equal(body.prompt, "return ");
      assert.equal(body.suffix, ";");
      assert(!body.messages);
      res.writeHead(200, { "content-type": "text/event-stream" });
      release = () =>
        res.end('data: {"choices":[{"text":" + b;"}]}\n\ndata: [DONE]\n\n');
      res.write('data: {"choices":[{"text":"a"}]}\n\n');
    },
    "fim",
  );
  fx.settings.timeout = 1;
  fx.vscode.window.activeTextEditor = {
    document: fx.doc,
    selection: { active: 7 },
  };
  let updated;
  const refreshed = new Promise((r) => (updated = r));
  fx.vscode.commands.executeCommand = async (id) => {
    if (id === "editor.action.inlineSuggest.hide") return;
    assert.equal(id, "editor.action.inlineSuggest.trigger");
    updated((await fx.ask())[0].insertText);
  };
  assert.equal((await fx.ask())[0].insertText, "a");
  release();
  const timeout = AbortSignal.timeout(2000);
  assert.equal(
    await Promise.race([
      refreshed,
      new Promise(
        (_, reject) =>
          (timeout.onabort = () => reject(Error("refresh timeout"))),
      ),
    ]),
    "a + b",
  );
  await new Promise((r) => setImmediate(r));
  fx.doc.version++;
  assert.equal((await fx.ask())[0].insertText, "a + b");
  assert.equal(fx.requests, 1);
});
test("VS Code FIM: new keystroke closes streaming HTTP request and suppresses pending refresh", async (t) => {
  let closed;
  const disconnected = new Promise((r) => (closed = r));
  const fx = await fixture(
    t,
    (_, res) => {
      res.on("close", closed);
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(
        'data: {"choices":[{"text":"a"}]}\n\ndata: {"choices":[{"text":" + b"}]}\n\n',
      );
    },
    "fim",
  );
  fx.vscode.window.activeTextEditor = {
    document: fx.doc,
    selection: { active: 7 },
  };
  assert.equal((await fx.ask())[0].insertText, "a");
  fx.doc.version++;
  for (const handler of fx.called.filter((x) => typeof x === "function"))
    handler({ document: fx.doc });
  await Promise.race([
    disconnected,
    new Promise(
      (_, reject) =>
        (AbortSignal.timeout(1000).onabort = () =>
          reject(Error("HTTP not aborted"))),
    ),
  ]);
  await new Promise((r) => setTimeout(r, 90));
  assert(!fx.called.includes("editor.action.inlineSuggest.trigger"));
});
test("corrupt storage still registers commands, offers cleanup and allows a new setup", async (t) => {
  for (const initial of ["{bad", '{"profiles":[null]}', '{"profiles":true}']) {
    const fx = await fixture(t, undefined, "responses", initial);
    assert(fx.called.includes("连接数据损坏，已重置"));
    assert(fx.called.includes("cleared"));
    assert.equal(typeof fx.commands["tabloom.panel"], "function");
    assert.equal((await fx.ask())[0].insertText, "a + b");
  }
});

test("sensitive paths are skipped before reading the cursor or other open files", async (t) => {
  const fx = await fixture(t);
  const paths = [
    "credentials.json",
    ".git/config",
    "User/settings.json",
    "User/profiles/x/settings.json",
    "Machine/settings.json",
    ".aws/credentials",
    ".envrc",
    "key.key",
    "id_rsa",
    "id_rsa.backup",
    ".ssh/sub/config",
    "client.p12",
    "client.pfx",
    ".npmrc",
    ".env.local",
    "private.pem",
    "C:\\a\\.SSH\\my.key.pub",
  ];
  const fail = () => assert.fail("sensitive document read");
  const original = fx.doc.getText;
  fx.doc.getText = fail;
  for (const path of paths) {
    fx.doc.fileName = path;
    assert.deepEqual(await fx.ask(), []);
  }
  assert.equal(fx.requests, 0);
  Object.assign(fx.doc, {
    fileName: "src/main.js",
    uri: { scheme: "file" },
    getText: original,
    lineCount: 1,
    lineAt: () => ({ text: "return ;" }),
  });
  fx.vscode.workspace.getWorkspaceFolder = () => ({ uri: "root" });
  fx.vscode.workspace.textDocuments = paths.map((fileName) => ({
    ...fx.doc,
    fileName,
    uri: { scheme: "file" },
    lineAt: fail,
    getText: fail,
  }));
  fx.settings.crossFile = fx.settings.style = true;
  assert.equal((await fx.ask())[0].insertText, "a + b");
});
test("delete aborts model list, benchmark, connection test and inline HTTP for that id", async (t) => {
  let count = 0,
    closed = 0,
    received,
    disconnected;
  const started = new Promise((r) => (received = r)),
    stopped = new Promise((r) => (disconnected = r));
  const fx = await fixture(t, (req, res) => {
    if (++count === 4) received();
    res.on("close", () => {
      if (++closed === 4) disconnected();
    });
    res.writeHead(200, { "content-type": "application/json" });
    res.write("{");
  });
  const api = fx.dashboard,
    p = api.state().profiles[0],
    other = new AbortController();
  const { benchmark } = require("../src/latency");
  const speed = new AbortController();
  const separate = api.requests.run("another", other, () => stopped);
  const pending = Promise.allSettled([
    fx.ask(),
    api.test(p),
    fx.commands["tabloom.models"](),
    api.requests.run(p.id, speed, () =>
      benchmark(p, fx.settings, speed.signal, () => {}),
    ),
  ]);
  const timeout = new Promise(
    (_, reject) =>
      (AbortSignal.timeout(2000).onabort = () =>
        reject(Error("not cancelled"))),
  );
  await Promise.race([started, timeout]);
  await api.remove(p);
  await Promise.race([stopped, timeout]);
  await pending;
  await separate;
  assert.equal(count, 4);
  assert.equal(closed, 4);
  assert(!other.signal.aborted);
  assert.equal(api.state().profiles.length, 0);
});

test("automatic completion uses bounded ranges for long JS, HTML, CSS and file start", async (t) => {
  const fx = await fixture(t);
  for (const [languageId, left, right] of [
    ["javascript", "return ", ";"],
    ["html", "<main>\n\n  ", "</main>"],
    ["css", "#", " {}"],
    ["javascript", "", "function sum() {}"],
  ]) {
    const source =
      (left ? "// previous\n".repeat(780) : "") +
      left +
      right +
      "\n".repeat(2000);
    const at = source.length - right.length - 2000;
    const ranges = [];
    Object.assign(fx.doc, {
      languageId,
      lineCount: 2780,
      version: fx.doc.version + 1,
      getText: (r) => {
        ranges.push(r.end - r.start);
        return source.slice(r.start, r.end);
      },
      lineAt: () => ({ text: "" }),
    });
    const items = await fx.provider.provideInlineCompletionItems(
      fx.doc,
      at,
      { triggerKind: 1 },
      { onCancellationRequested: () => ({ dispose() {} }) },
    );
    assert.equal(items.length, 1, languageId + left);
    assert(ranges.every((size) => size <= 4000));
  }
});
test("comment text is single-line, strings and disabled commentCode never request", async (t) => {
  const fx = await fixture(t, [
    " failing test\ndef foo():",
    "def wrong():",
    "return 42",
  ]);
  fx.doc.languageId = "python";
  const query = async (s) => {
    fx.doc.version++;
    fx.doc.getText = (r) => s.slice(r.start, r.end);
    return (
      await fx.provider.provideInlineCompletionItems(
        fx.doc,
        s.length,
        { triggerKind: 1 },
        { onCancellationRequested: () => ({ dispose() {} }) },
      )
    )[0]?.insertText;
  };
  assert.equal(await query("# TODO: fix the"), " failing test");
  assert.equal(await query("# TODO: write"), undefined);
  assert.equal(await query('msg = "hello wor'), undefined);
  fx.settings.completeComments = false;
  assert.equal(await query("# TODO: fix the"), undefined);
  fx.settings.commentCode = false;
  assert.equal(await query("# sum numbers\n"), undefined);
  assert.equal(fx.requests, 2);
  fx.settings.commentCode = true;
  assert.equal(await query("# sum numbers\n"), "return 42");
});
test("cache hit clears the last failure without an extra request", async (t) => {
  const fx = await fixture(t, (_, res, n) => {
    if (n === 2) res.writeHead(500).end("temporary");
    else res.end(JSON.stringify({ output_text: "a + b;" }));
  });
  const original = fx.doc.getText;
  assert.equal((await fx.ask()).length, 1);
  fx.doc.version++;
  fx.doc.getText = (r) => "let z =;".slice(r.start, r.end);
  assert.deepEqual(await fx.ask(), []);
  assert.match(fx.status.text, /请求失败/);
  fx.doc.version++;
  fx.doc.getText = original;
  assert.equal((await fx.ask()).length, 1);
  assert.doesNotMatch(fx.status.text, /请求失败/);
  assert.equal(fx.requests, 2);
});

test("slow request spins only until first stream token, cancellation clears it", async (t) => {
  let ready;
  const connected = new Promise((resolve) => {
    ready = resolve;
  });
  const fx = await fixture(t, (_, res) => ready(res));
  const result = fx.ask();
  const res = await connected;
  assert.doesNotMatch(fx.status.text, /spin/);
  await new Promise((resolve) => setTimeout(resolve, 180));
  assert.match(fx.status.text, /loading~spin/);
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  res.write('data: {"type":"response.output_text.delta","delta":"abc"}\n\n');
  assert.equal((await result)[0].insertText, "abc");
  assert.doesNotMatch(fx.status.text, /spin|失败/);
  fx.provider.cancel();
  res.end();
  assert.equal(fx.requests, 1);
});

test("cancelling while waiting clears the spinner without a failure", async (t) => {
  let ready;
  const connected = new Promise((resolve) => {
    ready = resolve;
  });
  const fx = await fixture(t, (_, res) => ready(res));
  const result = fx.ask();
  const res = await connected;
  await new Promise((resolve) => setTimeout(resolve, 180));
  assert.match(fx.status.text, /loading~spin/);
  fx.provider.cancel();
  assert.doesNotMatch(fx.status.text, /spin|失败/);
  res.end();
  assert.deepEqual(await result, []);
});

test("activation repairs a saved DeepSeek connection and switches back to FIM after next edit", async (t) => {
  const host = "https://api.deepseek.com";
  const old = {
    id: "ds",
    name: "DeepSeek",
    protocol: "chat",
    model: "demo",
    mode: "fim",
    fim: true,
    auth: "Bearer",
    key: "dummy",
    base: host,
    url: host + "/v1/completions",
    modelsUrl: host + "/v1/models",
  };
  const fx = await fixture(
    t,
    [],
    "responses",
    JSON.stringify({ profiles: [old], active: null }),
  );
  assert.equal(fx.dashboard.state().profiles[0].modelsUrl, host + "/models");
  await fx.dashboard.select(old.id);
  const calls = [];
  t.mock.method(global, "fetch", async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push([url, !!body.messages, body.max_tokens]);
    if (body.messages?.[0]?.content.includes("Implement the intent")) {
      assert.equal(body.stop, undefined);
      return Response.json({ choices: [{ message: { content: "run();" } }] });
    }
    return Response.json({
      choices: [
        body.messages ? { message: { content: "{}" } } : { text: "answer;" },
      ],
    });
  });
  assert.equal(
    await fx.nextEdit({ task: "next-edit", lines: [] }, new AbortController()),
    "{}",
  );
  const getText = fx.doc.getText;
  fx.doc.getText = (r) => "// sum\n".slice(r.start, r.end);
  assert.equal((await fx.ask())[0].insertText, "run();");
  fx.doc.getText = getText;
  fx.doc.version++;
  assert.equal((await fx.ask())[0].insertText, "answer");
  assert.deepEqual(calls, [
    [host + "/v1/chat/completions", true, 512],
    [host + "/v1/chat/completions", true, 512],
    [host + "/beta/completions", false, 96],
  ]);
});

test("switching during a completion cannot surface an old result or reuse its cache", async t => {
  let ready;
  const pending = new Promise(resolve => ready = resolve);
  const fx = await fixture(t, (_,res,n) => n===1 ? ready(res) : res.end(JSON.stringify({output_text:"fresh"})));
  const old = fx.dashboard.state().profiles[0];
  const first = fx.ask();
  const res = await pending;
  await fx.dashboard.save({...old, id:"second",model:"second"},true);
  res.end(JSON.stringify({output_text:"old"}));
  assert.deepEqual(await first,[]);
  assert.equal((await fx.ask())[0].insertText,"fresh");
  assert.equal(fx.requests,2);
});
test("changed suffix invalidates incremental suggestions; undo reuses identical context",async t=>{
  const fx=await fixture(t,["first","second"]);
  let text="return ;";
  fx.doc.getText=r=>text.slice(r.start,r.end);
  assert.equal((await fx.ask())[0].insertText,"first");
  text="return  + x;"; fx.doc.version++;
  assert.equal((await fx.ask())[0].insertText,"second");
  text="return ;"; fx.doc.version++;
  assert.equal((await fx.ask())[0].insertText,"first");
  assert.equal(fx.requests,2);
});

for(const protocol of ["fim","chat"])for(const stream of [true,false])
test("comment code retains blank lines "+protocol+" stream="+stream,async t=>{
 const raw="function total(a) {\n  const b = a * 2;\n\n  return b;\n}";
 const fx=await fixture(t,async(req,res)=>{
 let data="";for await(const chunk of req)data+=chunk;
 const body=JSON.parse(data);
 assert.equal(body.stop,undefined);
 assert.equal(body.max_tokens??body.max_completion_tokens,512);
 const obj={choices:[protocol==="fim"?{text:raw}:stream?{delta:{content:raw}}:{message:{content:raw}}]};
 if(stream)res.writeHead(200,{"Content-Type":"text/event-stream"}).end("data: "+JSON.stringify(obj)+"\n\ndata: [DONE]\n\n");
 else res.end(JSON.stringify(obj));
 },protocol);
 fx.settings.stream=stream;
 fx.doc.getText=r=>"// sum\n".slice(r.start,r.end);
 assert.equal((await fx.ask())[0].insertText,raw);
});
test("manual FIM requests just once even with three candidates",async t=>{
 const fx=await fixture(t,["value"],"fim");fx.settings.candidates=3;
 await fx.provider.provideInlineCompletionItems(fx.doc,7,{triggerKind:0},{onCancellationRequested:()=>({dispose(){}})});
 assert.equal(fx.requests,1);
});

test("FIM suppresses comment previews until code arrives and drops comment-only JSON", async (t) => {
  const seen = [];
  const url = await server(t, (req, res) => {
    if (req.url === "/json")
      return res.end(
        JSON.stringify({ choices: [{ text: "// more requirements" }] }),
      );
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const text of ["/", "/ one", "\n/", "* two", " */", "\nrun();"])
      res.write("data: " + JSON.stringify({ choices: [{ text }] }) + "\n\n");
    res.end("data: [DONE]\n\n");
  });
  for (const stream of [false, true]) {
    const output = await complete(
      {
        protocol: "chat",
        mode: "fim",
        model: "demo",
        url: url + (stream ? "/sse" : "/json"),
      },
      { ...options, commentMode: true, stream, onPartial: (s) => seen.push(s) },
      { prefix: "// task\n", language: "javascript", suffix: "" },
      new AbortController(),
    );
    assert.equal(output, stream ? "// one\n/* two */\nrun();" : "");
  }
  assert.deepEqual(seen, ["// one\n/* two */\nrun();"]);
});

test("native Tab editors skip automatic HTTP requests but allow manual completion", async (t) => {
  for (const appName of ["Cursor", "Windsurf"]) {
    const fx = await fixture(t, undefined, "responses", undefined, { appName, uiKind: 1 });
    assert.deepEqual(await fx.ask(), []);
    assert.equal(fx.requests, 0);
    const items = await fx.provider.provideInlineCompletionItems(
      fx.doc,
      7,
      { triggerKind: 0 },
      { onCancellationRequested: () => ({ dispose() {} }) },
    );
    assert.equal(items.length, 1);
    assert.equal(fx.requests, 1);
  }
});

test("local FIM detection verifies both suffixes and routes native, Qwen and standard formats", async (t) => {
  const { detectFim } = require("../src/local");
  const { profileOf, publicInfo, nextEditProfile } = require("../src/services");
  const calls = [];
  const base = await server(t, async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const b = JSON.parse(raw);
    calls.push({ path: req.url, b, auth: req.headers.authorization });
    const suffix = b.input_suffix || b.suffix || b.prompt.split("<|fim_suffix|>")[1] || "";
    const text = b.model === "ignores" ? "blueRiver" : suffix.match(/log\((\w+)\)/)?.[1];
    const reply = b.input_prefix ? { content: text } : { choices: [{ text }] };
    res.end(JSON.stringify(reply));
  });
  for (const [model, fimHint, expected] of [
    ["local", "infill", "infill"], ["Qwen2.5-Coder", "", "qwen"],
    ["other", "", "standard"], ["ignores", "", false],
  ]) {
    calls.length = 0;
    const d = { model, base: base + "/v1", protocol: "chat", mode: "chat", auth: "无认证", fimHint };
    const result = await detectFim(d, new AbortController());
    assert.equal(result, expected);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].auth, undefined);
    if (!result) continue;
    const p = profileOf({ ...d, fim: result, mode: "fim" });
    assert.equal(profileOf(publicInfo(p)).fim, p.fim);
    assert.equal(p.modelsUrl, base + "/v1/models");
    assert.equal(nextEditProfile(p).url, base + "/v1/chat/completions");
    assert.equal(calls[0].path, result === "infill" ? "/infill" : "/v1/completions");
    if (result === "qwen") {
      assert.match(calls[0].b.prompt, /^<\|fim_prefix\|>const <\|fim_suffix\|>.*<\|fim_middle\|>$/s);
      assert.equal(calls[0].b.suffix, undefined);
    }
  }
});

test("llama.cpp /infill streams native content and keeps next edit on the same server", async (t) => {
  const { profileOf, nextEditProfile } = require("../src/services");
  let payload;
  const base = await server(t, async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    payload = JSON.parse(raw);
    res.setHeader("content-type", "text/event-stream");
    res.end('data: {"content":"a + "}\n\ndata: {"content":"b"}\n\ndata: {"content":"","stop":true}\n\n');
  });
  const p = profileOf({ base, model: "demo", auth: "无认证", protocol: "chat", mode: "fim", fim: "infill" });
  assert.equal(await complete(p, options, ctx, new AbortController()), "a + b");
  assert.equal(payload.input_prefix, ctx.prefix);
  assert.equal(payload.input_suffix, ctx.suffix);
  assert.equal(payload.n_predict, 128);
  assert.equal(nextEditProfile(p).url, base + "/v1/chat/completions");
});

test("FIM probing skips remote addresses, explicit endpoints, cloud tags and cancelled requests", async (t) => {
  const spy = t.mock.method(global, "fetch", async () => { throw Error("unexpected request"); });
  const { detectFim } = require("../src/local");
  const d = { protocol: "chat", model: "demo", auth: "无认证", base: "http://127.0.0.1:1234/v1" };
  for (const change of [{ base: "https://example.org" }, { addressMode: "exact" }, { model: "abc:cloud" }, { auth: "Bearer" }])
    assert.equal(await detectFim({ ...d, ...change }, new AbortController()), false);
  const ctrl = new AbortController();
  ctrl.abort();
  assert.equal(await detectFim(d, ctrl), false);
  assert.equal(spy.mock.callCount(), 0);
});

test("discovery only reads the four fixed loopback lists without credentials or redirects", async (t) => {
  const urls = [];
  t.mock.method(global, "fetch", async (url, opts) => {
    urls.push([url.href, opts.headers.authorization, opts.redirect]);
    return Response.json({ data: url.port === "1234" ? [{ id: "demo" }] : [] });
  });
  const ports = await require("../src/local").discover(new AbortController().signal);
  assert.deepEqual(ports, [1234]);
  assert.deepEqual(urls, ["11434/api/tags", "1234/v1/models", "8080/v1/models", "8000/v1/models"]
    .map(path => ["http://127.0.0.1:" + path, undefined, "error"]));
});
