const test = require("node:test"),
  assert = require("node:assert/strict");
const s = require("../src/smart"),
  { build, clean } = require("../src/api");
test("smart trigger avoids mid-word edits and redundant delimiters", () => {
  for (const pair of [
    ["abc", "def"],
    ["let i=1;", ""],
    ["\n  }", ""],
    ["x\n\n  ", ""],
    ["//", ""],
  ])
    assert.equal(s.shouldTrigger(...pair), false);
  for (const pair of [
    ["a.", ""],
    ["x = ", ")"],
    ["if (ok) {\n  ", "\n}"],
  ])
    assert.equal(s.shouldTrigger(...pair), true);
});
test("comment to implementation after standalone multilingual instructions", () => {
  for (const [prefix, lang] of [
    ["// 创建一个函数\n  ", "java"],
    ["# sum elements\r\n", "python"],
    ["/* 计算 */\n", "typescript"],
    ["-- 查询\n", "sql"],
  ])
    assert(s.commentAbove(prefix, lang));
  for (const prefix of [
    "int a; // foo\n",
    '#include "abc"\n',
    "// foo\n  x",
    "// \n",
  ])
    assert(!s.commentAbove(prefix, "cpp"));
});
test("incremental completion uses exact same document and suffix across CRLF edits", () => {
  const d = { languageId: "java" },
    c = {
      doc: d,
      language: "java",
      prefix: "abc=",
      suffix: ";",
      time: Date.now(),
      offset: 4,
      version: 1,
      texts: ["test\nfoo", "try"],
    };
  assert.deepEqual(s.reuse(c, d, 2, 5, "bc=t", ";", 4, true), [
    "est\nfoo",
    "ry",
  ]);
  assert.deepEqual(s.reuse(c, d, 3, 10, "abc=test\r\n", ";", 12, true), [
    "foo",
  ]);
  for (const args of [
    [d, "bc=t", ")", true],
    [d, "bc=x", ";", true],
    [d, "bc=t", ";", false],
    [{ ...d }, "bc=t", ";", true],
  ])
    assert.equal(
      s.reuse(c, args[0], 2, 5, args[1], args[2], 4, args[3]),
      undefined,
    );
});
test("project style uses same workspace only and reports no snippets", () => {
  const doc = (file, languageId, text) => ({
    uri: { file, scheme: "file" },
    lineCount: 1,
    languageId,
    lineAt: () => ({ text }),
  });
  const a = doc("a", "typescript", "function testCase() {");
  const b = doc("b", "typescript", "  const someName='secret';");
  const c = doc("c", "typescript", '    let bad_style="other"');
  const v = {
    window: {},
    workspace: {
      textDocuments: [a, b, c],
      getWorkspaceFolder: (u) => ({
        uri: u.file === "c" ? "other" : "project",
      }),
    },
  };
  const style = s.projectStyle(v, a, () => false);
  assert.deepEqual(style, {
    indent: "2 spaces",
    openBrace: "same line",
    quotes: "single",
    naming: "camelCase",
    semicolons: "use",
  });
  assert.equal(s.projectStyle(v, a, (d) => d === b).quotes, undefined);
});
test("diagnostics filter and cap warnings and errors", () => {
  const ds = [
    [-5, 0],
    [0, 2],
    [1, 0],
    [3, 0],
    [0, 1],
    [-2, 1],
  ].map(([n, severity]) => ({
    range: { start: { line: 10 + n } },
    severity,
    message: "x".repeat(500),
  }));
  const out = s.diagnostics(
    { languages: { getDiagnostics: () => ds } },
    { uri: 1 },
    { line: 10 },
  );
  assert.deepEqual(
    out.map((x) => x.lineOffset),
    [0, 1, -2],
  );
  assert.equal(out[0].message.length, 220);
});
test("system customization covers all four protocols but not NES or raw FIM", () => {
  const options = {
    systemPrompt: "优先复用已有方法",
    commentMode: true,
    maxLines: 16,
    reasoning: "default",
  };
  const input = { prefix: "// 统计\n", suffix: "" };
  for (const protocol of ["responses", "messages", "chat", "ollama"]) {
    const body = JSON.parse(build({ protocol }, options, input).body);
    const prompt = body.instructions || body.system || body.messages[0].content;
    assert.match(prompt, /优先复用/);
    assert.match(prompt, /16 lines/);
    assert.match(prompt, /preceding comment/);
    assert(
      !build({ protocol }, options, { task: "next-edit" }).body.includes(
        "优先复用",
      ),
    );
  }
  assert(
    !build({ protocol: "ollama", fim: true }, options, input).body.includes(
      "优先复用",
    ),
  );
});
test("multiple candidates deduplicate and tolerate partial failure", async () => {
  const res = await s.generate(3, ["first"], async (i) => {
    if (i === 2) throw Error("no");
    return "second";
  });
  assert.deepEqual(res, ["first", "second"]);
  assert.deepEqual(await s.generate(3, [], async () => "same"), ["same"]);
  await assert.rejects(
    s.generate(2, [], async () => {
      throw Error("all failed");
    }),
    /all failed/,
  );
});
test("multiline function body survives semicolon inside the implementation", () => {
  assert.equal(
    clean("if(x){\n  x++;\n}\nreturn x;", { prefix: "", suffix: ";" }, 10),
    "if(x){\n  x++;\n}\nreturn x",
  );
});
