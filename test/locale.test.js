"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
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
test("every tr() call in src/ and media/ and every panel.html token has an English translation", () => {
  const en = require("../src/en.json");
  const root = path.join(__dirname, "..");
  const keys = new Set();
  const scanDir = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        scanDir(full);
        continue;
      }
      if (!entry.name.endsWith(".js")) continue;
      const code = fs.readFileSync(full, "utf8");
      for (const m of code.matchAll(
        /\btr\(\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)')\s*,?\s*\)/g,
      )) {
        const raw = m[1] !== undefined ? `"${m[1]}"` : `'${m[2]}'`;
        const value =
          m[1] !== undefined
            ? JSON.parse(raw)
            : m[2].replace(/\\(['"\\nrt])/g, (_, ch) =>
                ({ n: "\n", r: "\r", t: "\t" }[ch] || ch),
              );
        keys.add(value);
      }
    }
  };
  scanDir(path.join(root, "src"));
  scanDir(path.join(root, "media"));
  const html = fs.readFileSync(path.join(root, "media", "panel.html"), "utf8");
  for (const m of html.matchAll(/\{\{([^{}]+)\}\}/g)) {
    if (m[1] !== "VERSION") keys.add(m[1]);
  }
  const missing = [];
  const untranslated = [];
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(en, key)) {
      missing.push(key);
    } else if (typeof en[key] !== "string" || /[一-龥]/.test(en[key])) {
      untranslated.push(key);
    }
  }
  const unused = Object.keys(en).filter((key) => !keys.has(key));
  assert.deepEqual(missing, [], "Missing keys in src/en.json");
  assert.deepEqual(untranslated, [], "Untranslated Chinese in src/en.json");
  assert.deepEqual(unused, [], "Unused zombie keys in src/en.json");
});
