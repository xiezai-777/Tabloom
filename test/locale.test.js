"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { setLanguage, renderHtml } = require("../src/locale");
const { httpFailure } = require("../src/api");
const manifest = require("../package.json");
test("manifest has English and Chinese messages for every command and setting", () => {
  for (const pack of [
    require("../package.nls.json"),
    require("../package.nls.zh-cn.json"),
    require("../package.nls.zh-tw.json"),
  ]) {
    for (const id of JSON.stringify(manifest).matchAll(/"%([^%"]+)%"/g))
      assert.ok(pack[id[1]], id[1]);
  }
});
test("panel and errors use host locale and retain stable auth values", () => {
  const template = fs
    .readFileSync(require.resolve("../media/panel.html"), "utf8")
    .replace("{{VERSION}}", manifest.version);
  for (const lang of ["en", "de", "zh-cn"]) {
    setLanguage(lang);
    const s = renderHtml(template);
    assert.ok(s.includes('value="无认证"'));
    assert.ok(s.includes("Tabloom " + manifest.version));
    assert.ok(!s.includes("{{"));
    if (lang === "zh-cn") {
      assert.match(s, /保存并启用/);
      assert.match(httpFailure(404).message, /模型/);
    } else {
      assert.doesNotMatch(s.replace('value="无认证"', ""), /[一-龥]/);
      assert.match(s, /Save and enable/);
      assert.match(httpFailure(404).message, /model ID/);
    }
  }
});
