"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { complete, clean } = require("../src/api");
const ctx = { language: "javascript", prefix: "// demo\n", suffix: "" };
const sample = (n) => [
  "function demo() {",
  "",
  ...Array.from({ length: n - 4 }, (_, i) => "  // step " + i),
  "  return 42;",
  "}",
];
for (const stream of [false, true])
  for (const newline of ["\n", "\r\n"])
    test(
      "comment line limits " + JSON.stringify({ stream, newline }),
      async (t) => {
        let raw;
        t.mock.method(global, "fetch", async () => {
          if (!stream) return Response.json({ choices: [{ text: raw }] });
          const events = raw
            .split(/(\r|\n)/)
            .filter(Boolean)
            .map(
              (text) =>
                "data: " + JSON.stringify({ choices: [{ text }] }) + "\n\n",
            )
            .join("");
          return new Response(events + "data: [DONE]\n\n", {
            headers: { "content-type": "text/event-stream" },
          });
        });
        for (const n of [15, 16, 17])
          for (const finishBlock of [false, true]) {
            raw = sample(n).join(newline);
            const previews = [];
            const output = await complete(
              {
                protocol: "chat",
                mode: "fim",
                url: "https://mock.example",
                model: "test",
              },
              {
                stream,
                finishBlock,
                commentMode: true,
                maxLines: 16,
                timeout: 3,
                onPartial: (x) => previews.push(x),
              },
              ctx,
              new AbortController(),
            );
            const expected = sample(n)
              .slice(0, finishBlock ? n : 16)
              .join("\n");
            assert.equal(output, expected);
            if (stream) assert.equal(previews.at(-1), expected);
          }
      },
    );
test("bounded block extension respects structure, suffix and next declarations", () => {
  const block = [
    "function f() {",
    "  if (a) {",
    '    log("}");',
    "  }",
    "  return 1;",
    "}",
  ].join("\n");
  assert.equal(clean(block + "\nfunction g() {}", ctx, 3, true, true), block);
  assert.equal(
    clean(sample(21).join("\n"), ctx, 16, true, true),
    sample(21).slice(0, 16).join("\n"),
  );
  assert.equal(
    clean(
      block + "\n}",
      { ...ctx, prefix: "function outer() {\n", suffix: "\n}" },
      3,
      true,
      true,
    ),
    block,
  );
  assert.equal(
    clean(
      "def f():\n    x = 1\n    return x\n\ndef g():\n    pass",
      { ...ctx, language: "python" },
      2,
      true,
      true,
    ),
    "def f():\n    x = 1\n    return x",
  );
  assert.equal(clean(block, ctx, 1, false, true), "function f() {");
});

test("Python only extends through a dedent or a complete top-level terminator", () => {
  const { blockLines } = require("../src/quality");
  const base = ["def f():", "    x=1"];
  for (const tail of [
    ["    x+=1", "    print(x)"],
    ["    if x:", "        return x"],
    ["    return ("],
    ["    return x +"],
    Array(8).fill("    x+=1"),
  ]) {
    assert.equal(blockLines([...base, ...tail], 2, "python"), 2);
  }
  for (const end of ["return x", "pass", "raise ValueError()"]) {
    assert.equal(blockLines([...base, "    " + end], 2, "python"), 3);
  }
  assert.equal(
    blockLines([...base, "    print(x)", "def next():"], 2, "python"),
    3,
  );
});
