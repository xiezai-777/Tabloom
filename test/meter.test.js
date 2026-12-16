"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createMeter, rates } = require("../src/meter");
const { complete } = require("../src/api");
const p = {
  id: "demo",
  protocol: "chat",
  model: "deepseek-flash",
  mode: "fim",
  url: "https://api.deepseek.com/beta/completions",
};

test("reported usage, custom pricing and connection isolation", () => {
  const meter = createMeter();
  const call = meter.begin(p, "inline", "private");
  call.observe({
    usage: {
      prompt_tokens: 100,
      prompt_cache_hit_tokens: 80,
      completion_tokens: 10,
    },
  });
  call.finish("private", true);
  call.finish("", false);
  meter.hit(p.id);
  const row = meter.snapshot(p.id);
  assert.equal(row.cost, (20 * 2 + 80 * 0.04 + 10 * 8) / 1e6);
  assert.equal(row.reported, 1);
  assert.equal(row.cache, 1);
  assert.equal(row.incomplete, 0);
  assert.equal(meter.snapshot("other").inline, 0);
  assert.doesNotMatch(JSON.stringify(row), /private|deepseek/);
  assert.deepEqual(rates(p, { "deepseek-flash": [1, 3] }), [1, 3, 1]);
  assert.equal(rates({ ...p, url: "https://example.com/" }), null);
  meter.remove(p.id);
  assert.equal(meter.snapshot(p.id).inline, 0);
});

test("physical sends include rejected checks and both Ollama attempts", async (t) => {
  const meter = createMeter();
  const model = {
    ...p,
    protocol: "ollama",
    url: "http://localhost:11434/api/generate",
    model: "test-meter",
  };
  const ctx = { language: "typescript", prefix: "const a = ", suffix: ";" };
  const mock = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ thinking: "start" }),
  );
  mock.mock.mockImplementationOnce(
    async () => Response.json({ thinking: "start" }),
    0,
  );
  mock.mock.mockImplementationOnce(
    async () =>
      Response.json({ response: "123", prompt_eval_count: 5, eval_count: 1 }),
    1,
  );
  const options = {
    meter,
    timeout: 3,
    maxLines: 1,
    maxTokens: 32,
    stream: false,
  };
  await complete(model, options, ctx, new AbortController());
  mock.mock.mockImplementation(async () => new Response("", { status: 401 }));
  await assert.rejects(
    complete(p, { ...options, callKind: "checks" }, ctx, new AbortController()),
  );
  const row = meter.snapshot(p.id);
  assert.equal(row.inline, 2);
  assert.equal(row.checks, 1);
  assert.equal(row.incomplete, 2);
  assert.equal(row.reported, 1);
  assert.equal(row.unpriced, 1);
});

test("next-edit streams collect usage once and distinguish estimates", async (t) => {
  const meter = createMeter();
  const events = [
    { choices: [{ delta: { content: "{}" } }] },
    { choices: [], usage: { prompt_tokens: 20, completion_tokens: 2 } },
  ];
  t.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(
        events.map((e) => "data: " + JSON.stringify(e) + "\n\n").join("") +
          "data: [DONE]\n\n",
        { headers: { "content-type": "text/event-stream" } },
      ),
  );
  const result = await complete(
    p,
    { meter, callKind: "next", stream: true, timeout: 5 },
    { task: "next-edit", lines: [] },
    new AbortController(),
  );
  assert.equal(result, "{}");
  meter.begin(p, "inline", "123456").finish("123", true);
  const row = meter.snapshot(p.id);
  assert.equal(row.next, 1);
  assert.equal(row.input, 22);
  assert.equal(row.output, 3);
  assert.equal(row.reported, 1);
  assert.equal(row.estimated, 1);
});

test("balanced mode ignores ordinary typing and recognizes structural changes", () => {
  const m = {};
  new Function(
    "module",
    "require",
    require("node:fs").readFileSync(require.resolve("../src/next"), "utf8"),
  )(m, (id) =>
    id === "vscode"
      ? {}
      : id === "./locale"
        ? require("../src/locale")
        : require("../src/services"),
  );
  const { significantChange } = m.exports;
  assert.equal(significantChange({ text: "a", rangeLength: 0 }), false);
  assert.equal(significantChange({ text: "", rangeLength: 5 }), false);
  assert.equal(significantChange({ text: "newName", rangeLength: 7 }), true);
  assert.equal(
    significantChange({ text: "return { id }", rangeLength: 0 }),
    true,
  );
});
