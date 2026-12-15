"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { runInNewContext } = require("node:vm");
const { profileOf, publicInfo } = require("../src/services");

// Execute the webview's real event handlers without a VS Code dependency.
function panel() {
  const messages = [],
    fields = new Map();
  function field(id) {
    if (!fields.has(id))
      fields.set(id, {
        value: "",
        checked: false,
        focus() {},
        validity: { valid: true },
        querySelectorAll: () => [],
        classList: { toggle() {} },
        replaceChildren() {},
        setAttribute() {},
      });
    return fields.get(id);
  }
  const context = {
    URL,
    acquireVsCodeApi: () => ({ postMessage: (m) => messages.push(m) }),
    document: { getElementById: field, querySelectorAll: () => [] },
    window: {
      addEventListener(type, fn) {
        if (type === "message") this.message = fn;
      },
    },
    navigator: { platform: "" },
    MutationObserver: class {
      observe() {}
    },
    clearTimeout,
    setTimeout,
  };
  runInNewContext(
    ["panelStats.js", "panel.js"]
      .map((file) => readFileSync(require.resolve("../media/" + file), "utf8"))
      .join("\n"),
    context,
  );
  field("base").value = "https://example.com/v1";
  field("model").value = "demo";
  field("auth").value = "Bearer";
  field("protocol").value = "chat";
  return { field, messages, context };
}
for (const action of ["models", "save"]) {
  test("new connection forwards API key for " + action, () => {
    const { field, messages } = panel();
    field("key").value = " test-secret ";
    if (action === "models") field("fetch").onclick();
    else field("connection").onsubmit({ preventDefault() {} });
    const message = messages.at(-1);
    assert.equal(message.type, action);
    const profile = profileOf(message.data);
    assert.equal(profile.key, "test-secret");
    assert.equal(publicInfo(profile).hasKey, true);
    assert(!JSON.stringify(publicInfo(profile)).includes("test-secret"));
    const blank = { ...message.data, key: "" };
    assert.equal(profileOf(blank, profile).key, profile.key);
    assert.throws(
      () => profileOf({ ...blank, base: "https://other.example" }, profile),
      /API Key/,
    );
  });
}
test("unconfirmed key changes cannot trigger an automatic model request", async () => {
  const { field, messages } = panel();
  field("key").value = "dummy";
  field("key").onpaste();
  field("key").onchange();
  await new Promise((r) => setTimeout(r, 550));
  assert(!messages.some((m) => m.type === "models"));
  assert.match(field("hint").textContent, /先保存确认/);
  field("fetch").onclick();
  assert.equal(messages.at(-1).manual, true);
  field("modelsPath").value = "/unapproved";
  field("modelsPath").onchange();
  assert.match(field("hint").textContent, /先保存确认/);
});
test("same origin edits are neutral, cross origin changes warn", () => {
  const { field, context } = panel();
  runInNewContext(
    'id="p";profiles=[{id,base:"https://example.com/v1",hasKey:true,protocol:"chat",auth:"Bearer"}];trustedTarget=target()',
    context,
  );
  let error;
  field("hint").classList.toggle = (_, v) => (error = v);
  field("base").value = "https://example.com/beta";
  field("base").onchange();
  assert.equal(field("hint").textContent, "地址已修改，保存后生效");
  assert.equal(error, false);
  field("base").value = "https://other.example.com";
  field("key").value = "dummy";
  field("base").onchange();
  assert.equal(error, true);
});

test("inline confirmation is text-only, cancellable and bound to the current form", () => {
  const { context, field, messages } = panel();
  const save = () => field("connection").onsubmit({ preventDefault() {} });
  save();
  const ask = () =>
    context.window.message({
      data: {
        seq: messages.at(-1).seq,
        type: "confirmAddress",
        token: "one",
        action: "save",
        url: "https://example.org",
        modelsUrl: "https://example.org/models",
      },
    });
  ask();
  assert.equal(field("addressCheck").hidden, false);
  assert.match(field("addressDetail").textContent, /可能产生费用/);
  field("cancelAddress").onclick();
  field("approveAddress").onclick();
  assert.equal(messages.at(-1).type, "cancel");
  save();
  ask();
  field("approveAddress").onclick();
  assert.equal(messages.at(-1).token, "one");
  assert.equal(field("addressCheck").hidden, true);
});

test("setup preview changes no connection and cannot overwrite a custom draft", () => {
  const { field, messages, context } = panel();
  field("key").value = "private";
  runInNewContext("dirty = true", context);
  for (const name of ["quickFast", "quickSmart", "quickLocal"]) {
    field(name).onclick();
    assert.equal(field("base").value, "https://example.com/v1");
    field("applyGoal").onclick();
    assert.equal(field("model").value, "demo");
    assert.equal(field("key").value, "private");
    assert.equal(field("base").value, "https://example.com/v1");
  }
  field("switchChat").onclick();
  assert.equal(field("base").value, "https://example.com/v1");
  assert(!messages.some((m) => m.type === "save" || m.type === "models"));
});
test("local setup discovers only loopback models; smart and fast do not auto-send", () => {
  for (const goal of ["quickFast", "quickSmart", "quickLocal"]) {
    const { field, messages, context } = panel();
    field("model").value = field("base").value = "";
    context.Event = class {};
    field("protocol").dispatchEvent = () => {};
    field("mode").dispatchEvent = () => {};
    field(goal).onclick();
    field("applyGoal").onclick();
    const requests = messages.filter((m) => m.type === "models");
    if (goal === "quickLocal") {
      assert.equal(requests.length, 1);
      assert.equal(requests[0].data.base, "http://127.0.0.1:11434");
      assert.equal(requests[0].data.key, "");
      assert.equal(requests[0].data.protocol, "ollama");
    } else {
      assert.equal(requests.length, 0);
      assert.equal(field("fast").checked, goal === "quickFast");
      assert.equal(field("mode").value, goal === "quickFast" ? "fim" : "chat");
      assert.equal(field("model").value, "deepseek-flash");
    }
  }
});

test("workspace authorization is managed outside the global preferences form", () => {
  const { field, messages } = panel();
  field("projectSymbols").onclick();
  assert.equal(messages.at(-1).type, "projectSymbols");
  assert.equal(messages.at(-1).data, undefined);
});
