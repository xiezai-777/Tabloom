"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { complete, build } = require("../src/api");
const {
  profileOf,
  modelEndpoint,
  nextEditProfile,
  restoreProfile,
} = require("../src/services");
const origin = "https://api.deepseek.com";
const data = {
  protocol: "chat",
  base: origin,
  auth: "Bearer",
  key: "dummy",
  model: "deepseek-flash",
};
const options = { maxTokens: 96, timeout: 2, stream: false };
const code = { prefix: "let a = ", suffix: ";" };
const edit = { task: "next-edit", lines: [{ line: 1, text: "a()" }] };
const packet = (p, ctx) => JSON.parse(build(p, options, ctx).body);

test("DeepSeek root, v1, beta and copied FIM paths use beta and root models", () => {
  for (const path of [
    "",
    "/",
    "/v1",
    "/v1/",
    "/beta",
    "/beta/completions",
    "/v1/completions",
  ]) {
    const p = profileOf({ ...data, base: origin + path });
    assert.equal(p.url, origin + "/beta/completions");
    assert.equal(modelEndpoint(p), origin + "/models");
    assert.equal(packet(p, code).prompt, code.prefix);
  }
  assert.equal(
    profileOf({ ...data, modelsPath: "/custom" }).modelsUrl,
    origin + "/custom",
  );
});

test("legacy generated DeepSeek URLs recover without changing secrets, ids or explicit routes", () => {
  const old = {
    ...profileOf(data),
    url: origin + "/v1/completions",
    modelsUrl: origin + "/v1/models",
  };
  const repaired = restoreProfile(old);
  assert.deepEqual(repaired, {
    ...old,
    url: origin + "/beta/completions",
    modelsUrl: origin + "/models",
  });
  assert.equal(
    restoreProfile({ ...old, modelsPath: "/list", modelsUrl: origin + "/list" })
      .modelsUrl,
    origin + "/list",
  );
  for (const patch of [
    { addressMode: "exact" },
    { mode: "chat" },
    { fim: "prefix" },
    { url: old.url + "?custom=1" },
    { base: "https://example.org" },
  ]) {
    const p = { ...old, ...patch };
    assert.deepEqual(restoreProfile(p), p);
  }
});

test("DeepSeek next edit sends one Chat request through the host and direct paths, leaving FIM intact", async (t) => {
  const requests = [];
  t.mock.method(global, "fetch", async (url, init) => {
    const body = JSON.parse(init.body);
    requests.push({ url, body });
    return Response.json({
      choices: [{ message: { content: "{}" }, text: "abc" }],
    });
  });
  for (const p of [
    profileOf({ ...data, base: origin + "/beta" }),
    profileOf({
      ...data,
      base: origin + "/beta/completions",
      addressMode: "exact",
    }),
    { ...profileOf(data), url: origin + "/v1/completions" },
  ]) {
    const before = structuredClone(p);
    for (const candidate of [nextEditProfile(p), p]) {
      await complete(candidate, options, edit, new AbortController());
      const { url, body } = requests.at(-1);
      assert.equal(url, origin + "/v1/chat/completions");
      assert.equal(body.max_tokens, 96);
      assert.deepEqual(body.thinking, { type: "disabled" });
      assert.equal(body.messages[0].role, "system");
      assert.deepEqual(JSON.parse(body.messages[1].content), edit);
      for (const key of ["max_completion_tokens", "prompt", "suffix", "stop"])
        assert(!(key in body));
    }
    await complete(p, options, code, new AbortController());
    assert.equal(requests.at(-1).url, origin + "/beta/completions");
    assert.equal(requests.at(-1).body.prompt, code.prefix);
    assert.deepEqual(p, before);
  }
  assert.equal(requests.length, 9);
});

test("only the official DeepSeek Chat API switches token fields", () => {
  for (const path of ["", "/v1", "/beta"]) {
    const p = profileOf({ ...data, mode: "chat", base: origin + path });
    assert.equal(packet(p, code).max_tokens, 96);
    assert.equal(packet(p, code).max_completion_tokens, undefined);
  }
  for (const base of [
    "https://api.openai.com",
    "https://api.deepseek.com.evil.example",
    "https://proxy.deepseek.com",
    origin + ":8443",
    "https://api.siliconflow.cn/v1",
  ]) {
    const p = profileOf({ ...data, base });
    assert.equal(p.url, new URL(base).origin + "/v1/completions");
    const chat = nextEditProfile(p);
    assert.equal(chat.url, new URL(base).origin + "/v1/chat/completions");
    assert.equal(packet(chat, edit).max_completion_tokens, 96);
    assert.equal(packet(chat, edit).thinking, undefined);
    assert.equal(packet({ ...chat, compat: true }, code).thinking, undefined);
    assert.equal(packet({ ...chat, compat: true }, edit).max_tokens, 96);
  }
});

test("custom exact, prefix, Ollama and Codestral next-edit behavior is preserved", () => {
  for (const base of [
    "https://example.org/beta/completions",
    origin + "/private/completions",
  ]) {
    const exact = profileOf({ ...data, base, addressMode: "exact" });
    assert.equal(exact.url, base);
    assert.throws(() => nextEditProfile(exact), /Chat/);
  }
  const prefix = profileOf({
    ...data,
    fim: "prefix",
    base: "https://example.org/generate",
    addressMode: "exact",
  });
  assert.equal(nextEditProfile(prefix).url, prefix.url);
  const ollama = profileOf({
    ...data,
    protocol: "ollama",
    mode: "fim",
    base: "http://localhost:11434",
  });
  assert.equal(nextEditProfile(ollama), ollama);
  const codestral = profileOf({
    ...data,
    base: "https://api.mistral.ai/v1/fim",
  });
  assert.equal(
    nextEditProfile(codestral).url,
    "https://api.mistral.ai/v1/chat/completions",
  );
});
