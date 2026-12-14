"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { Script } = require("node:vm");
const { clean } = require("../src/api");
const { snippets } = require("../src/adapt");
const { generate } = require("../src/smart");

function insert(prefix, raw, suffix, language = "javascript") {
  return clean(raw, { prefix, suffix, language }, 12);
}
for (const [prefix, raw, suffix, expected] of [
  ["Math.min(max, ", "Math.max(min, value)", ");", "Math.max(min, value)"],
  ["Math.min(max, ", "Math.max(min, value));", ");", "Math.max(min, value)"],
  ["outer(", "inner(x);", ");", "inner(x)"],
  ["outer(", "inner(x))", ");", "inner(x)"],
  ["outer(", "inner(x)", ");\nnext();", "inner(x)"],
  ["a[", "b[i]", "]", "b[i]"],
  ["const x = {", "nested: {a: 1}", "};", "nested: {a: 1}"],
  ["f(", 'g(")")', ");", 'g(")")'],
  ["f(", "g(/* ) */ x)", ");", "g(/* ) */ x)"],
  ["f(", "g(/[(]/)", ");", "g(/[(]/)"],
  ["f(", 'g(");")', ");", 'g(");")'],
  ["const msg = '", "hello'", "';", "hello"],
  ["returnValue(", "sum(x, y));\nnext();", ");\nnext();", "sum(x, y)"],
]) {
  test("cursor splice: " + prefix + "|" + suffix + " with " + raw, () => {
    const result = insert(prefix, raw, suffix);
    assert.equal(result, expected);
    assert.doesNotThrow(() => new Script(prefix + result + suffix));
  });
}
test("strip echoed comment and function header, preserve indentation", () => {
  const head = "// 计算总价\nfunction total(items) {";
  assert.equal(
    insert(head + "\n  ", head + "\n  return sum(items);\n}", "\n}"),
    "return sum(items);",
  );
  assert.equal(
    insert("// 计算总价\n", "// 计算总价\nconst total = sum(items);", ""),
    "const total = sum(items);",
  );
  assert.equal(
    insert(
      "# 合计\ndef total(items):",
      "# 合计\ndef total(items):\n    return sum(items)",
      "",
      "python",
    ),
    "\n    return sum(items)",
  );
});
test("keep distinct repeated statements and occurrences of suffix inside strings", () => {
  assert.equal(insert("tick();\n", "tick();", ""), "tick();");
  assert.equal(insert("const s = ", '"done();";', ";\ndone();"), '"done();"');
  assert.equal(
    insert("const s = ", '"done();"', "done();", "plaintext"),
    '"done();"',
  );
});
test("invalid candidates are removed independently", async () => {
  const raw = ["a + * b", "a[b)", "a + b"];
  const results = await generate(3, [], async (i) =>
    insert("const answer = ", raw[i], ";"),
  );
  assert.deepEqual(results, ["a + b"]);
  assert.equal(insert("return ", "foo(x]", "", "python"), "");
  assert.equal(
    insert("def f():\n    ", "return f(')')", "", "python"),
    "return f(')')",
  );
});
test("prefer referenced function definitions over mentions within the same workspace", () => {
  const doc = (lines) => ({
    languageId: "javascript",
    uri: { scheme: "file" },
    lineCount: lines.length,
    lineAt: (i) => ({ text: lines[i] }),
  });
  const docs = [
    doc(["// totalPrice checkout shoppingCart customer"]),
    doc(["totalPrice(shoppingCart, customer)"]),
    doc(["export function totalPrice(items) {", "  return sum(items);", "}"]),
  ];
  const related = snippets(
    doc([]),
    docs,
    () => ({ uri: "root" }),
    () => false,
    "// checkout shoppingCart customer\nreturn totalPrice(",
    "",
  );
  assert.match(related[0], /export function totalPrice/);
});
test("several nested calls can share the same closing sequence", () => {
  for (let depth = 1; depth <= 6; depth++) {
    const prefix = "outer(".repeat(depth),
      suffix = ")".repeat(depth) + ";";
    for (let inside = 1; inside <= 5; inside++) {
      const expression = "inner(".repeat(inside) + "x" + ")".repeat(inside);
      for (let echoed = 0; echoed <= depth; echoed++) {
        const raw = expression + ")".repeat(echoed) + ";";
        assert.equal(
          insert(prefix, raw, suffix),
          expression,
          prefix + raw + suffix,
        );
      }
    }
  }
});
test("reject broken complete expressions and keep open-ended fragments", () => {
  assert.equal(insert("f(", "sum(x", ");"), "");
  assert.equal(insert("const answer = ", "x + ", ";"), "");
  assert.equal(insert("if (ok) ", "{", ""), "{");
  assert.equal(insert("const s = ", '"[)"', ";"), '"[)"');
  assert.equal(insert("x = ", "a // b[0]", "", "python"), "a // b[0]");
});
test("select arrow functions and Python definitions ahead of usage", () => {
  for (const [languageId, code] of [
    ["javascript", "export const getPrice = item => item.price;"],
    ["python", "def getPrice(item):"],
  ]) {
    const doc = (text) => ({
      languageId,
      uri: { scheme: "file" },
      lineCount: 1,
      lineAt: () => ({ text }),
    });
    const docs = [doc("getPrice(product)"), doc(code)];
    assert.equal(
      snippets(
        doc(""),
        docs,
        () => ({ uri: "root" }),
        () => false,
        "getPrice(product)",
        "",
      )[0],
      code,
    );
  }
});

test("comment-to-code skips only comments, respecting language and the displayed line limit", () => {
  for (const [language, comment] of [
    ["javascript", "/* first */ // second\n\n/** unfinished"],
    ["typescript", "  // note\n/* a\nb */"],
    ["python", "# todo\n  # second"],
    ["sql", "-- todo\n/* more */"],
    ["lua", "--[[a\nb]]"],
    ["html", "<!-- a\nb -->"],
    ["powershell", "<# block\nend #>"],
  ]) {
    assert.equal(
      clean(comment, { language, prefix: "", suffix: "" }, 12, true),
      "",
    );
  }
  const js = { language: "javascript", prefix: "// task\n", suffix: "" };
  assert.equal(clean("// note", js, 2), "// note");
  assert.equal(clean("// note\nrun();", js, 1, true), "");
  for (const text of ["/* note */ run();", 'const x = "//";', "--count;"])
    assert.equal(clean(text, js, 2, true), text);
  for (const [language, text] of [
    ["cpp", "#include <map>"],
    ["python", "x = 5 // 2"],
    ["css", "#app {}"],
  ])
    assert.equal(clean(text, { ...js, language }, 2, true), text);
});
