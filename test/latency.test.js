"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { build, networkFailure } = require("../src/api");
const { measurements, publicInfo, profileOf } = require("../src/services");
const { tune, route, benchmark, recommend } = require("../src/latency");
const opt = {
  stream: true,
  timeout: 2,
  delay: 300,
  maxLines: 4,
  maxTokens: 256,
  crossFile: true,
};
const ctx = { prefix: "return ", suffix: ";", language: "javascript" };
const p = {
  model: "primary",
  protocol: "chat",
  fast: true,
  fastModel: "vendor/DeepSeek-V4-Flash",
};
async function serve(t, handle) {
  const server = http.createServer(handle);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return "http://127.0.0.1:" + server.address().port;
}
for (const protocol of ["responses", "chat", "messages", "ollama"]) {
  test("gateway parameters are independent of DeepSeek model names: " + protocol, () => {
    const url = "https://gateway.example/v1";
    for (const task of [ctx, { task: "next-edit" }])
      for (const options of [opt, { ...opt, reasoning: "high" }]) {
        const parameters = (model) => {
          const body = JSON.parse(build({ protocol, model, url }, options, task).body);
          delete body.model;
          return body;
        };
        const expected = parameters("primary");
        for (const model of ["DeepSeekV4.1Flash", "deepseek/deepseek-v4-pro", "deepseek-r1:7b"])
          assert.deepEqual(parameters(model), expected);
      }
  });
}
test("official host aliases, no extra vendor fields on other servers", () => {
  const packet = (url) => JSON.parse(build({ ...p, url }, opt, ctx).body);
  assert.deepEqual(
    packet("https://api.deepseek.com/v1/chat/completions").thinking,
    { type: "disabled" },
  );
  assert.equal(
    packet("https://api.deepseek.com.example.com/v1").thinking,
    undefined,
  );
  assert.equal(packet("https://example.com/api").thinking, undefined);
});
test("no reasoning control; workspace fallback and 30 second default", () => {
  const manifest = require("../package.json");
  assert.deepEqual(manifest.extensionKind, ["ui", "workspace"]);
  const props = manifest.contributes.configuration.properties;
  assert.equal(props["tabloom.timeout"].default, 30);
  assert(!props["tabloom.reasoning"]);
  assert.doesNotMatch(
    require("node:fs").readFileSync(
      require.resolve("../media/panel.html"),
      "utf8",
    ),
    /reasoning|推理强度/,
  );
});
test("only plain automatic suggestions use the fast route; retain source for cache and manual use", () => {
  const profile = profileOf({
    ...p,
    base: "https://example.com",
    auth: "Bearer",
    key: "private",
  });
  const visible = publicInfo(profile);
  assert.equal(visible.fastModel, p.fastModel);
  assert(!visible.key);
  const fast = tune(profile, opt, true);
  const large = {
    prefix: "a".repeat(3000),
    suffix: "b".repeat(800),
    related: ["file"],
  };
  const request = route(profile, fast, large);
  assert.equal(fast.delay, 120);
  assert.equal(fast.maxTokens, 96);
  assert.equal(fast.maxLines, 1);
  assert.equal(request.profile.model, p.fastModel);
  assert.equal(request.input.prefix.length, 1400);
  assert.equal(request.input.suffix.length, 320);
  assert(!request.input.related);
  assert.equal(large.related.length, 1);
  assert.equal(
    route(profile, tune(profile, opt, false), large).profile.model,
    "primary",
  );
  assert.equal(
    route(profile, tune(profile, { ...opt, commentMode: true }, true), large)
      .profile.model,
    "primary",
  );
  assert.equal(
    route(profile, fast, { task: "next-edit" }).profile.model,
    "primary",
  );
});
test("benchmark uses short examples and ends at first SSE code line without waiting for EOF", async (t) => {
  const requests = [];
  const url = await serve(t, async (req, res) => {
    let data = "";
    for await (const chunk of req) data += chunk;
    requests.push(JSON.parse(data));
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write('data: {"choices":[{"delta":{"content":"answer;\\n"}}]}\n\n');
  });
  const report = await benchmark(
    { ...p, url },
    opt,
    new AbortController().signal,
    () => {},
  );
  assert.equal(requests.length, 3);
  assert(
    requests.every(
      (r) => r.model === p.fastModel && !("thinking" in r),
    ),
  );
  assert(
    report.rows.every((r) => r.ok && r.headers <= r.first && r.first <= r.ms),
  );
  assert.match(report.advice, /秒/);
  assert.match(recommend([{ ok: true, ms: 8100, first: 8000 }]), /首字较慢/);
});
test("hard failures stop benchmark without exposing response body, API key or query", async (t) => {
  const url = await serve(t, (_, res) => res.writeHead(401).end("private"));
  const report = await benchmark(
    { ...p, url: url + "/?key=private", key: "private" },
    opt,
    new AbortController().signal,
    () => {},
  );
  assert.equal(report.rows.length, 1);
  assert.match(report.rows[0].error, /401/);
  assert(!JSON.stringify(report).includes("private"));
  assert.match(networkFailure({ cause: { code: "ENOTFOUND" } }).message, /DNS/);
});
test("diagnostics identify timeout phase; cancelled requests do not count as failures", async (t) => {
  const url = await serve(t, (_, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.flushHeaders();
  });
  const profile = { ...p, url };
  const m = measurements();
  await assert.rejects(
    m.run(profile, { ...opt, timeout: 0.25 }, ctx, new AbortController()),
    /首个输出超时/,
  );
  const ctrl = new AbortController();
  ctrl.abort();
  await assert.rejects(m.run(profile, opt, ctx, ctrl), { name: "AbortError" });
  assert.equal(m.get(profile).count, 1);
  assert.match(m.get(profile).failure.error, /首个输出超时/);
  await assert.rejects(
    benchmark(profile, opt, ctrl.signal, () => {}),
    { name: "AbortError" },
  );
});
test("intentional empty inline responses do not appear as connection errors",async t=>{
 const url=await serve(t,(_,res)=>res.end(JSON.stringify({choices:[{text:""}]})));
 const m=measurements(),profile={...p,url};
 await m.run(profile,{...opt,interactive:true},ctx,new AbortController());
 assert.equal(m.get(profile).ok,0);
 assert.equal(m.get(profile).failure,undefined);
});
