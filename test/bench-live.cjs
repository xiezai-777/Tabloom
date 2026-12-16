"use strict";
// Explicit opt-in. Only generated examples, no editor contents, no model text in logs.
const { complete } = require("../src/api");
const { setTimeout: wait } = require("node:timers/promises");
const inputs = [
  ["typescript", "function sum(a: number, b: number) {\n  return ", ";\n}"],
  [
    "java",
    "class Orders {\n  int total(int price, int count) {\n    int subtotal = ",
    ";\n    return subtotal;\n  }\n}",
  ],
];

async function benchmark(profile, report) {
  if (
    profile.model !== "deepseek-flash" ||
    profile.mode !== "fim" ||
    new URL(profile.url).origin !== "https://api.deepseek.com"
  )
    throw Error("Expected official DeepSeek Flash FIM");
  const meter = require("../src/meter").createMeter();
  let failures = 0;
  for (let i = 0; i < 200; i++) {
    const [language, head, suffix] = inputs[i % 2];
    const prefix = "// Example " + Math.floor(i / 2) + "\n" + head;
    const start = performance.now();
    const elapsed = () => Math.round(performance.now() - start);
    let ready = null,
      headers = null,
      first = null,
      valid = false,
      error = false;
    await wait(120);
    try {
      const result = await complete(
        profile,
        {
          meter,
          stream: true,
          timeout: 12,
          maxTokens: 96,
          maxLines: 1,
          onPartial(text) {
            if (text.trim()) ready ??= elapsed();
          },
        },
        { language, prefix, suffix },
        new AbortController(),
        () => {
          first = elapsed();
        },
        () => {
          headers = elapsed();
        },
      );
      valid = !!result?.trim();
      if (valid) ready ??= elapsed();
    } catch {
      error = true;
    }
    report({
      i,
      language,
      ready,
      headers,
      first,
      total: elapsed(),
      valid,
      error,
    });
    failures = error ? failures + 1 : 0;
    if (failures >= 3) break;
  }
  report({ meter: meter.snapshot(profile.id) });
}
module.exports = { benchmark };
if (require.main === module) {
  if (!process.env.DEEPSEEK_API_KEY || !process.argv.includes("--paid"))
    throw Error(
      "Set DEEPSEEK_API_KEY and pass --paid for 200 chargeable requests",
    );
  benchmark(
    {
      protocol: "chat",
      mode: "fim",
      fim: true,
      model: "deepseek-flash",
      url: "https://api.deepseek.com/beta/completions",
      key: process.env.DEEPSEEK_API_KEY,
    },
    (row) => console.log(JSON.stringify(row)),
  );
}
