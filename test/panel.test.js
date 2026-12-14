"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { runInNewContext } = require("node:vm");
const { profileOf, publicInfo } = require("../services");

// Execute the webview's real event handlers without a VS Code dependency.
function panel() {
  const messages = [],
    fields = new Map();
  function field(id) {
    if (!fields.has(id))
      fields.set(id, {
        value: "",
        checked: false,
        validity: { valid: true },
        querySelectorAll: () => [],
        classList: { toggle() {} },
        replaceChildren() {},
        setAttribute() {},
      });
    return fields.get(id);
  }
  runInNewContext(readFileSync(require.resolve("../media/panel.js"), "utf8"), {
    acquireVsCodeApi: () => ({ postMessage: (m) => messages.push(m) }),
    document: { getElementById: field, querySelectorAll: () => [] },
    window: { addEventListener() {} },
    navigator: { platform: "" },
    MutationObserver: class {
      observe() {}
    },
    clearTimeout,
    setTimeout,
  });
  field("base").value = "https://example.com/v1";
  field("model").value = "demo";
  field("auth").value = "Bearer";
  field("protocol").value = "chat";
  return { field, messages };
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
