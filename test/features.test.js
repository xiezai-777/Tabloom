const test = require("node:test"),
  assert = require("node:assert/strict");
const {
  urls,
  profileOf,
  publicInfo,
  listModels,
  parseEdit,
  measurements,
  stats,
} = require("../src/services");
const { snippets } = require("../src/snippets");
const { build, complete } = require("../src/api");
const http = require("node:http");
async function server(t, handler) {
  const s = http.createServer(handler);
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  t.after(() => {
    s.closeAllConnections();
    s.close();
  });
  return "http://127.0.0.1:" + s.address().port;
}
const opt = {
  stream: true,
  maxLines: 3,
  maxTokens: 144,
  timeout: 3,
  reasoning: "default",
};
const ctx = { prefix: "x = ", suffix: ";", language: "js" };
const input = {
  base: "https://gateway.example/prefix/v1",
  protocol: "responses",
  key: "dummy-test-key",
  auth: "Bearer",
  model: "x",
};
test("gateway paths, complete URL, exact route, custom list path", () => {
  assert.equal(urls(input).url, input.base + "/responses");
  assert.equal(
    urls({ ...input, base: input.base + "/responses", protocol: "chat" }).url,
    input.base + "/chat/completions",
  );
  assert.equal(
    urls({ ...input, protocol: "messages" }).modelsUrl,
    input.base + "/models",
  );
  const routes = urls({
    ...input,
    mode: "exact",
    modelsPath: "/custom/models",
  });
  assert.equal(routes.url, input.base);
  assert.equal(routes.modelsUrl, "https://gateway.example/custom/models");
  assert.throws(() => urls({ ...input, modelsPath: "//another.site/models" }));
  assert.throws(() =>
    urls({ ...input, base: "https://gateway.example/?key=test" }),
  );
});
test("no stored key in webview or forwarded to a different provider", () => {
  const p = profileOf(input);
  assert(!JSON.stringify(publicInfo(p)).includes(input.key));
  assert.equal(profileOf({ ...input, key: "" }, p).key, input.key);
  assert.throws(() =>
    profileOf({ ...input, key: "", base: "https://other.example" }, p),
  );
  assert.throws(() =>
    profileOf({ ...input, key: "", protocol: "messages" }, p),
  );
});
test("Anthropic pagination, same-origin endpoint, auth and deduplication", async (t) => {
  const base = await server(t, (req, res) => {
    assert.equal(req.headers["x-api-key"], input.key);
    assert.equal(req.headers["anthropic-version"], "2023-06-01");
    assert.equal(req.method, "GET");
    assert(req.url.startsWith("/v1/models"));
    res.end(
      JSON.stringify(
        req.url.includes("after_id=x")
          ? { data: [{ id: "a" }, { id: "x" }] }
          : { data: [{ id: "x" }], has_more: true, last_id: "x" },
      ),
    );
  });
  const p = profileOf({
    ...input,
    base,
    protocol: "messages",
    auth: "x-api-key",
  });
  assert.deepEqual(await listModels(p), ["a", "x"]);
  await assert.rejects(
    listModels({ ...p, modelsUrl: "https://example.com/x" }),
    /同源/,
  );
});
test("OpenAI models and missing route", async (t) => {
  const base = await server(t, (req, res) => {
    assert.equal(req.headers.authorization, "Bearer " + input.key);
    if (req.url === "/v1/models")
      res.end(JSON.stringify({ data: [{ id: "gpt" }, "flash"] }));
    else res.writeHead(404).end();
  });
  assert.deepEqual(await listModels(profileOf({ ...input, base })), [
    "flash",
    "gpt",
  ]);
  await assert.rejects(
    listModels(profileOf({ ...input, base, modelsPath: "/wrong" })),
    /404/,
  );
});
for (const stream of [true, false])
  test(
    "Ollama " + (stream ? "NDJSON" : "JSON") + " tags, FIM and completions",
    async (t) => {
      const base = await server(t, async (req, res) => {
        assert.equal(req.headers.authorization, undefined);
        if (req.url === "/api/tags")
          return res.end(JSON.stringify({ models: [{ name: "qwen:7b" }] }));
        assert.equal(req.url, "/api/generate");
        let raw = "";
        for await (const x of req) raw += x;
        const data = JSON.parse(raw);
        assert.equal(data.options.num_predict, 144);
        assert.equal(data.prompt, "x = ");
        assert.equal(data.suffix, ";");
        if (!stream) return res.end(JSON.stringify({ response: "42;" }));
        res.writeHead(200, { "Content-Type": "application/x-ndjson" });
        res.write('{"response":"4","done":false}\n{"res');
        res.end('ponse":"2;","done":true}\n');
      });
      const p = profileOf({
        base,
        protocol: "ollama",
        auth: "无认证",
        model: "qwen:7b",
        fim: true,
      });
      assert.deepEqual(await listModels(p), ["qwen:7b"]);
      const m = measurements();
      assert.equal(
        await m.run(p, { ...opt, stream }, ctx, new AbortController()),
        "42",
      );
      assert.equal(m.get(p).ok, 1);
      assert.equal(m.get({ ...p, model: "other" }).count, 0);
      assert.equal(
        JSON.parse(build(p, opt, { task: "next-edit" }).body).format,
        "json",
      );
    },
  );
test("Ollama thinking models retry with think:false, cache per model, and self-heal on 400", async (t) => {
  const seen = [];
  let rejectThink = false;
  const base = await server(t, async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const data = JSON.parse(raw);
    seen.push({ model: data.model, think: data.think, stream: data.stream });
    if (data.model === "qwen2.5-coder:3b") {
      if (Object.hasOwn(data, "think")) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ error: "does not support thinking" }));
      }
      return res.end(JSON.stringify({ response: "a + b;" }));
    }
    if (rejectThink && Object.hasOwn(data, "think")) {
      res.statusCode = 400;
      return res.end(JSON.stringify({ error: "does not support thinking" }));
    }
    if (data.stream) {
      res.writeHead(200, { "Content-Type": "application/x-ndjson" });
      if (data.think !== false && !rejectThink) {
        res.write('{"response":"","thinking":"Let me think","done":false}\n');
        res.end('{"response":"","thinking":"...","done":true}\n');
        return;
      }
      res.write('{"response":"4","done":false}\n');
      res.end('{"response":"2;","done":true}\n');
      return;
    }
    if (data.think !== false && !rejectThink) {
      return res.end(JSON.stringify({ response: "", thinking: "reasoning..." }));
    }
    res.end(JSON.stringify({ response: "42;" }));
  });
  const qwen3 = profileOf({
    base,
    protocol: "ollama",
    auth: "无认证",
    model: "qwen3:4b",
    mode: "chat",
  });
  const coder = profileOf({
    base,
    protocol: "ollama",
    auth: "无认证",
    model: "qwen2.5-coder:3b",
    mode: "fim",
  });
  const { complete } = require("../src/api");
  // Non-thinking model never receives think:false.
  assert.equal(
    await complete(coder, { ...opt, stream: false }, ctx, new AbortController()),
    "a + b",
  );
  // First streaming call on qwen3 detects thinking and retries once with think:false.
  assert.equal(
    await complete(qwen3, { ...opt, stream: true }, ctx, new AbortController()),
    "42",
  );
  // Second call reuses the in-memory cache and sends think:false immediately.
  assert.equal(
    await complete(qwen3, { ...opt, stream: false }, ctx, new AbortController()),
    "42",
  );
  assert.deepEqual(
    seen.map((x) => [x.model, x.think]),
    [
      ["qwen2.5-coder:3b", undefined],
      ["qwen3:4b", undefined],
      ["qwen3:4b", false],
      ["qwen3:4b", false],
    ],
  );
  // If the tag is later replaced with a non-thinking model returning 400, cache self-heals.
  rejectThink = true;
  seen.length = 0;
  assert.equal(
    await complete(qwen3, { ...opt, stream: false }, ctx, new AbortController()),
    "42",
  );
  assert.deepEqual(
    seen.map((x) => x.think),
    [false, undefined],
  );
  // Fresh non-streaming thinking model also detects JSON thinking and retries once.
  rejectThink = false;
  seen.length = 0;
  const qwen3Json = profileOf({
    base,
    protocol: "ollama",
    auth: "无认证",
    model: "qwen3:8b",
    mode: "chat",
  });
  assert.equal(
    await complete(
      qwen3Json,
      { ...opt, stream: false },
      ctx,
      new AbortController(),
    ),
    "42",
  );
  assert.deepEqual(
    seen.map((x) => [x.model, x.think]),
    [
      ["qwen3:8b", undefined],
      ["qwen3:8b", false],
    ],
  );
});
test("latency summary with failures", () => {
  assert.deepEqual(
    stats([
      { ok: true, first: 15, ms: 70 },
      { ok: true, first: 35, ms: 110 },
      { ok: false, ms: 500 },
    ]),
    { avg: 90, p95: 110, count: 3, ok: 2, first: 25, last: 500 },
  );
});
test("strict edit validation", () => {
  const context = { lines: [{ line: 2, text: "foo()" }] };
  const edit = { line: 2, before: "foo()", after: "bar()" };
  assert.deepEqual(parseEdit(JSON.stringify(edit), context), edit);
  assert.equal(parseEdit("{}", context), undefined);
  for (const change of [{ line: 4 }, { before: "fo()" }, { after: "a\0b" }])
    assert.throws(() =>
      parseEdit(JSON.stringify({ ...edit, ...change }), context),
    );
});
test("bounded same-workspace related snippets", () => {
  const doc = (file, code, lang = "java") => ({
    uri: { scheme: "file", file },
    languageId: lang,
    lineCount: 1,
    lineAt: () => ({ text: code }),
  });
  const current = doc("a", ""),
    others = [
      doc("a", "WeatherData"),
      doc("b", "WeatherData temperature"),
      doc("a", "WeatherData private", "python"),
      doc("secret", "WeatherData secret"),
      doc("a", "boring"),
    ];
  const r = snippets(
    current,
    others,
    (u) => ({ uri: u.file === "secret" ? "a" : u.file }),
    (d) => d.uri.file === "secret",
    "WeatherData temperature",
    "",
  );
  assert.deepEqual(r, ["WeatherData"]);
});
for (const scenario of [
  "approve",
  "cancel",
  "stale",
  "typing",
  "expiry",
  "indent",
  "dismiss",
])
  test("NES preview " + scenario, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let changed, selectionChanged;
    const flags=new Map();
    const actions = {},
      applied = [],
      flashes = [],
      marks = [];
    const editor = {
      document: {
        version: 5,
        lineCount: 1,
        lineAt: () => ({ text: "old()", range: 1 }),
        languageId: "js",
      },
      selection: { active: { line: 0, character: scenario==="indent"?0:1 } },
      setDecorations(type, ranges) {
        if (type.borderStyle) marks.push(ranges);
      },
      revealRange() {},
      edit(fn) {
        fn({ replace: (range, text) => applied.push(text) });
        editor.document.version++;
        return true;
      },
    };
    const v = {
      window: {
        activeTextEditor: editor,
        createTextEditorDecorationType: (opts) => opts,
        createStatusBarItem: () => ({ show() {}, hide() {} }),
        onDidChangeActiveTextEditor() {},
        onDidChangeTextEditorSelection(fn){selectionChanged=fn;},
        showInformationMessage: async () => {
          if (scenario === "stale") editor.document.version++;
          return scenario === "cancel" ? undefined : "应用";
        },
        showErrorMessage: (e) => assert.fail(e),
      },
      commands: { executeCommand(cmd,key,val){if(cmd==="setContext")flags.set(key,val);} },
      workspace: {
        onDidChangeTextDocument(fn) {
          changed = fn;
        },
        onDidCloseTextDocument() {},
      },
      DecorationRangeBehavior: { ClosedClosed: 1 },
      MarkdownString:class {appendCodeblock(s){return s}},
      Selection:class {constructor(pos){this.active=pos}},
      Range: class {
        constructor(l, start, r, end) {
          this.span = [start, end];this.start={isEqual(other){return other===this}};
        }
      },
      ThemeColor: class {},
      StatusBarAlignment: { Right: 1 },
      TextEditorRevealType: { InCenterIfOutsideViewport: 1 },
    };
    const m = {};
    new Function(
      "module",
      "require",
      require("node:fs").readFileSync(require.resolve("../src/next"), "utf8"),
    )(m, (id) => (id === "vscode" ? v : id==="./locale"?require("../src/locale"):require("../src/services")));
    let requests = 0, suspended = 0;
    const reset = m.exports.installNext({
      suspend: () => suspended++,
      auto: () => true,
      effects: {
        enabled: true,
        motion: true,
        flash: (_, range) => {
          flashes.push(range.span);
        },
      },
      register: (id, fn) => (actions[id] = fn),
      allowed: () => true,
      subscriptions: [],
      run: async (ctx) => {
        requests++;
        if (requests > 1) assert.equal(ctx.change.inserted, "run()");
        return JSON.stringify({ line: 1, before: "old()", after: "run()" });
      },
    });
    const manual = ["approve", "cancel", "stale"].includes(scenario);
    if(manual){
      await actions.next();
      assert.equal(reset.blocked(), true);
      assert.deepEqual(applied,[]);
      await actions.review();
      assert.deepEqual(applied,[]);
      if(scenario==="stale")editor.document.version++;
      if(scenario==="cancel")actions.dismiss();else await actions.review();
    }
    else {
      const type = () =>
        changed({
          document: editor.document,
          contentChanges: [{ text: "x", range: { start: { line: 0 } } }],
        });
      type();
      t.mock.timers.tick(1600);
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(marks.at(-1).length, 1);
      if(scenario==="indent"){
        assert.equal(flags.get("tabloom.indenting"),true);
        assert.equal(flags.get("tabloom.hasEdit"),true);
        const binding=require("../package.json").contributes.keybindings.find(k=>k.command==="tabloom.review"&&k.key==="tab");
        assert.match(binding.when,/!tabloom\.indenting/);
        editor.selection.active.character=1;
        selectionChanged({textEditor:editor});
        assert.equal(flags.get("tabloom.indenting"),false);
        editor.selection.active.character=0;
        selectionChanged({textEditor:editor});
        assert.equal(flags.get("tabloom.indenting"),true);
        actions.dismiss();
        assert.equal(flags.get("tabloom.indenting"),false);
      }
      else if (scenario === "expiry") t.mock.timers.tick(15000);
      else if (scenario === "dismiss") actions.dismiss();
      else type();
    }
    assert.equal(reset.blocked(), false);
    assert.equal(suspended, 1);
    assert.equal(requests, scenario === "approve" ? 2 : 1);
    assert.deepEqual(marks[0][0].span, [0, 3]);
    assert.deepEqual(marks.at(-1), []);
    assert.deepEqual(
      flashes,
      !manual
        ? []
        : scenario === "approve"
          ? [
              [0, 3],
              [0, 3],
            ]
          : [[0, 3]],
    );
    assert.deepEqual(applied, scenario === "approve" ? ["run()"] : []);
  });

test("next edit replaces a unique anchor while preserving the line", () => {
  const ctx = { lines: [{ line: 7, text: "    return oldName(user);" }] };
  const predict = (before, after) =>
    parseEdit(JSON.stringify({ line: 7, before, after }), ctx);
  assert.equal(
    predict("oldName", "newName").after,
    "    return newName(user);",
  );
  assert.equal(predict("oldName", "oldName"), undefined);
  assert.throws(() => predict("e", "x"), /不匹配/);
  assert.throws(() => predict("missing", "x"), /不匹配/);
});
test("next edit retries transient failures once, separates timeout and cancellation", async () => {
  const m = {};
  new Function(
    "module",
    "require",
    require("node:fs").readFileSync(require.resolve("../src/next"), "utf8"),
  )(m, (id) => (id === "vscode" ? {} : require("../src/"+id)));
  const request = m.exports.requestEdit;
  let n = 0;
  assert.equal(
    await request(
      async () => {
        if (!n++) throw Error("ECONNRESET");
        return "{}";
      },
      {},
      new AbortController(),
    ),
    "{}",
  );
  assert.equal(n, 2);
  for (const [reason, pattern, count] of [
    ["ECONNRESET", /网络请求失败/, 2],
    ["等待响应头超时", /每次 3 秒/, 2],
    ["HTTP 401", /401/, 1],
  ]) {
    n = 0;
    await assert.rejects(
      request(
        async () => {
          n++;
          throw Error(reason);
        },
        {},
        new AbortController(),
      ),
      pattern,
    );
    assert.equal(n, count);
  }
  const ctrl = new AbortController();
  n = 0;
  await assert.rejects(
    request(
      async () => {
        n++;
        ctrl.abort();
        throw Error("ECONNRESET");
      },
      {},
      ctrl,
    ),
    { name: "AbortError" },
  );
  assert.equal(n, 1);
});
test("multi-line edits require complete adjacent source lines",()=>{
 const ctx={lines:[{line:3,text:"old("},{line:4,text:"  x)"}]};
 const edit={line:3,before:"old(\n  x)",after:"newCall(\n  x,\n  y)"};
 const parse=x=>parseEdit(JSON.stringify({...edit,...x}),ctx);
 assert.deepEqual(parse({}),edit);
 assert.throws(()=>parse({before:"old(\n  z)"}));
 assert.throws(()=>parse({before:"old"}));
 assert.throws(()=>parse({after:"x\n".repeat(12)}));
 ctx.lines[1].line=5;
 assert.throws(()=>parse({}));
});

test("next edit rejects glued statements, broken boundaries and duplicate anchors", () => {
  function edit(text, after, before = text, language = "javascript") {
    return parseEdit(JSON.stringify({ line: 1, before, after }), {
      language, lines: text.split("\n").map((text, i) => ({ line: i+1, text })),
    });
  }
  for (const args of [
    ["old()", "new()"], ["x();", "x();y();"], ["a()\nb()", "a()b()"],
    ["foo(", "bar["], ["f()", "f([)]"], ["f(x)", "f(x))"],
    ["return old();", "return run();", "old()"],
    ["x();", "x(); y();", undefined, "java"],
    ["x()", "x()y()", undefined, "java"],
  ]) assert.throws(() => edit(...args), {code:"STALE_EDIT"});
  assert(edit("foo(", "bar("));
  assert(edit("x();", 'log("); "); // ]'));
  assert(edit("x()", "y() # (", undefined, "python"));
  assert(edit("x();", "for (i=0; i<5; i++) x();"));
});
