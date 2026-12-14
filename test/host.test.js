"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { profileOf, modelEndpoint, publicInfo } = require("../src/services");
const input = {
  mode: "fim",
  protocol: "chat",
  auth: "Bearer",
  key: "fake",
  base: "https://api.deepseek.com/beta",
  model: "demo",
};
test("DeepSeek beta uses root list on manual input and saved legacy profiles", () => {
  const p = profileOf(input);
  assert.equal(p.modelsUrl, "https://api.deepseek.com/models");
  assert.equal(
    modelEndpoint({ ...p, modelsUrl: "https://api.deepseek.com/beta/models" }),
    p.modelsUrl,
  );
  assert.equal(
    profileOf({ ...input, modelsPath: "/custom" }).modelsUrl,
    "https://api.deepseek.com/custom",
  );
  assert.equal(
    profileOf({ ...input, base: "https://example.org/beta" }).modelsUrl,
    "https://example.org/beta/models",
  );
});
function host(p) {
  const messages = [];
  let receive;
  const page = {
    onDidDispose() {},
    webview: {
      onDidReceiveMessage(fn) {
        receive = fn;
      },
      postMessage(m) {
        messages.push(m);
      },
    },
  };
  const v = {
    window: {
      createWebviewPanel: () => page,
      showWarningMessage: () => assert.fail("unexpected native modal"),
    },
    ViewColumn: { Active: 1 },
  };
  const mod = {};
  const path = require.resolve("../src/panel");
  new Function(
    "module",
    "require",
    "__dirname",
    require("node:fs").readFileSync(path, "utf8"),
  )(
    mod,
    (id) =>
      id === "vscode" ? v : require("node:module").createRequire(path)(id),
    require("node:path").dirname(path),
  );
  const api = {
    state: () => ({ profiles: [p] }),
    requests: require("../src/requests").connectionRequests(),
    options: () => ({ timeout: 2 }),
  };
  mod.exports.dashboard(api).open();
  return { messages, receive, api };
}
test("only explicit refresh reports 404, untrusted auto attempts never call fetch", async (t) => {
  let sent = 0;
  t.mock.method(global, "fetch", async () => {
    sent++;
    return new Response("", { status: 404 });
  });
  const p = profileOf(input),
    { messages, receive } = host(p);
  const request = { type: "models", id: p.id, data: publicInfo(p) };
  await receive({
    ...request,
    data: { ...request.data, modelsPath: "/unconfirmed" },
  });
  assert.equal(sent, 0);
  await receive(request);
  assert.equal(sent, 1);
  assert.equal(messages.at(-1).type, "modelsDone");
  await receive({ ...request, manual: true });
  assert.match(messages.at(-1).text, /404/);
});
test("only identical origins, protocol and auth reuse a saved key", () => {
  const p = profileOf({
    ...input,
    mode: "chat",
    base: "https://api.deepseek.com",
  });
  const change = { ...input, key: "" };
  assert.equal(profileOf(change, p).key, "fake");
  assert.equal(
    profileOf({ ...change, base: "https://API.DEEPSEEK.com:443/other" }, p).key,
    "fake",
  );
  for (const delta of [
    { base: "https://api.deepseek.com.evil.example" },
    { base: "https://api.deepseek.com:8080" },
    { auth: "x-api-key" },
    { protocol: "messages" },
  ])
    assert.throws(() => profileOf({ ...change, ...delta }, p), /API Key/);
});
test("cross-origin refresh waits for confirmation and never reuses a previous secret", async (t) => {
  const p = profileOf(input),
    { api, receive, messages } = host(p);
  const sent = [];
  t.mock.method(global, "fetch", async (url, options) => {
    sent.push(options.headers.authorization);
    return Response.json({ data: [{ id: "ok" }] });
  });
  const msg = {
    type: "models",
    manual: true,
    id: p.id,
    data: { ...publicInfo(p), base: "https://other.example" },
  };
  await receive(msg);
  assert.match(messages.at(-1).text, /API Key/);
  msg.data.key = "new";

  await receive(msg);
  await receive({ ...msg, manual: false });
  assert.equal(sent.length, 0);
  await receive(msg);
  await receive({ ...msg, token: messages.at(-1).token });
  assert.deepEqual(sent, ["Bearer new"]);
});
test("new keyed refresh waits for approval, remembers exact targets and honors cancellation", async (t) => {
  const { messages, receive } = host(
    profileOf({ ...input, base: "https://old.example" }),
  );
  let sent = 0;
  t.mock.method(global, "fetch", async () => {
    sent++;
    return Response.json({ data: [] });
  });
  const msg = { type: "models", manual: true, id: "", data: input };
  await receive(msg);
  assert.equal(messages.at(-1).type, "confirmAddress");
  assert.equal(sent, 0);
  await receive({ ...msg, token: messages.at(-1).token });
  await receive(msg);
  assert.equal(sent, 2);
  const changed = { ...msg, data: { ...input, modelsPath: "/other" } };
  await receive(changed);
  const token = messages.at(-1).token;
  await receive({ type: "cancel" });
  await receive({ ...changed, token });
  assert.equal(sent, 2);
  assert.equal(messages.at(-1).type, "confirmAddress");
});
test("save skips native modal, asks once for new destinations and rejects stale approvals", async () => {
  const p = profileOf(input);
  const { api, receive, messages } = host(p);
  const saved = [];
  api.save = (profile, approved) => {
    assert.equal(approved, true);
    saved.push(profile);
    return false;
  };
  const msg = { type: "save", seq: 1, data: input };
  await receive(msg);
  const check = messages.at(-1);
  assert.equal(check.type, "confirmAddress");
  assert.equal(JSON.stringify(check).includes(input.key), false);
  assert.equal(saved.length, 0);
  await receive({ ...msg, token: check.token });
  assert.equal(saved.length, 1);
  await receive({
    ...msg,
    id: p.id,
    data: { ...publicInfo(p), model: "other" },
  });
  assert.equal(saved.length, 2);
  assert.equal(saved[1].key, input.key);
  const change = {
    ...msg,
    id: p.id,
    data: { ...input, base: "https://example.org" },
  };
  await receive(change);
  await receive({
    ...change,
    token: messages.at(-1).token,
    data: { ...input, base: "https://other.example" },
  });
  assert.equal(saved.length, 2);
  assert.equal(messages.at(-1).type, "confirmAddress");
});
