"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { scan, imports, declarations, render } = require("../src/declarations");
const { build } = require("../src/api");
const { route } = require("../src/latency");
const worker =
  "package demo;\nimport demo.util.ItemTransfer;\nclass Worker { int transfer(Inventory src, Inventory dst, int limit) { return ItemTransfer.";
const source =
  "package demo.util; import demo.Inventory; public class ItemTransfer {" +
  '/* SENTINEL */ @Tag(value="SENTINEL") public static int move(Inventory src,\nInventory dst, int limit) { if (true) { return SENTINEL; } }' +
  'public static void pushItems(Inventory src) {} private static final String INTERNAL="SENTINEL"; }';
const info = imports(scan(worker, true).tokens, true);
const ref = info.refs[0];
const item = declarations(source, ref, false);
const expected =
  "// class ItemTransfer { static int move(Inventory src, Inventory dst, int limit); static void pushItems(Inventory src); }\n";
test("Java imports, package boundaries, overloads, initializer and visibility", () => {
  assert.equal(ref.name, "ItemTransfer");
  assert.equal(render([item]), expected);
  assert.equal(
    declarations(source, { ...ref, pkg: "wrong" }, false),
    undefined,
  );
  const cls =
    "package demo.util; public class ItemTransfer { public static int MAX=123; public static int move(int n){return 0;} public static int move(String s){return 1;} void local(){} }";
  assert.equal(declarations(cls, ref, false).members.length, 3);
  assert.equal(declarations(cls, ref, true).members.length, 4);
  assert.equal(render([declarations(cls, ref, true)]).includes("123"), false);
  const stat = imports(
    scan(
      "import static demo.util.ItemTransfer.move; class A { int x=move(1); }",
      true,
    ).tokens,
    true,
  );
  assert.equal(declarations(cls, stat.refs[0], false).members.length, 2);
  assert.equal(
    info.refs.some((x) => x.name === "Inventory" && x.pkg === "demo"),
    true,
  );
});
test("local bindings and default argument removal", () => {
  const { refs } = imports(
    scan("import Foo, { run as start } from './lib'; Foo.go(); start();", false)
      .tokens,
    false,
  );
  const js =
    "export default class C { static go(limit=123){} } export function run(src, dst='SENTINEL') {return 0;}";
  assert.equal(
    render(refs.map((r) => declarations(js, r, false))),
    "// class Foo { static go(limit); }\n// function start(src, dst);\n",
  );
  assert.equal(
    declarations(
      "export function run(n: number): string {return '';}",
      refs[1],
      false,
    ).fn,
    "start(n: number): string",
  );
});
for (const fast of [true, false])
  for (const [protocol, fim] of [
    ["chat", true],
    ["chat", "prefix"],
    ["ollama", true],
  ]) {
    test("wire " + protocol + "/" + fim + " fast=" + fast, () => {
      const p = { protocol, fim, model: "fixture" };
      const ctx = {
        language: "java",
        prefix: " ".repeat(5000) + worker,
        suffix: ";\n}}",
        symbols: [item],
      };
      const opt = { fast, symbolContext: true, maxTokens: 96 };
      const { input, profile } = route(p, opt, ctx);
      const send = (o) => JSON.parse(build(profile, o, input).body);
      const body = send(opt);
      const key = fim === "prefix" ? "prefix" : "prompt";
      const baseline = ctx.prefix.slice(fast ? -1400 : -4000);
      assert.equal(body[key], expected + baseline);
      assert.equal(body.suffix, ctx.suffix);
      assert.equal(ctx.prefix.length, 5000 + worker.length);
      assert.equal(send({ ...opt, symbolContext: false })[key], baseline);
      assert.equal(send({ ...opt, commentText: true })[key], baseline);
      assert.equal(send({ ...opt, commentMode: true })[key], baseline);
      assert.equal(
        /SENTINEL|INTERNAL|symbols/.test(JSON.stringify(body)),
        false,
      );
      if (key === "prefix")
        assert.equal(body.messages[0].content, "Complete the code.");
    });
  }
test("ordinary chat and next edit do not serialize symbol data", () => {
  for (const task of [undefined, "next-edit"]) {
    const p = {
      protocol: "chat",
      mode: task ? "fim" : "chat",
      model: "fixture",
    };
    const ctx = { task, prefix: "a", suffix: "b", symbols: [item] };
    assert.equal(
      /ItemTransfer|symbols/.test(build(p, { symbolContext: true }, ctx).body),
      false,
    );
  }
});
test("whole declarations within character budget", () => {
  const symbols = Array.from({ length: 10 }, (_, i) => ({
    name: "Item" + i,
    members: Array.from(
      { length: 20 },
      (_, j) => "int method" + j + "(String value)",
    ),
  }));
  for (const fast of [false, true]) {
    const s = render(symbols, fast);
    assert.equal(s.length <= (fast ? 600 : 1200), true);
    assert.equal(s.endsWith("; }\n"), true);
    assert.equal(s.includes("method8("), false);
  }
});
test("workspace warmup, dependency invalidation and local HTTP", async (t) => {
  const fs = require("node:fs/promises");
  const path = require("node:path");
  const root = await fs.realpath(
    await fs.mkdtemp(path.join(require("node:os").tmpdir(), "tabloom-")),
  );
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, "demo", "util"), { recursive: true });
  const events = {},
    listen = (k) => (f) => {
      events[k] = f;
      return {
        dispose() {
          delete events[k];
        },
      };
    };
  const uri = (fsPath) => ({ scheme: "file", fsPath, toString: () => fsPath });
  const doc = (path, body) => ({
    uri: uri(path),
    languageId: "java",
    version: 1,
    lineCount: 1,
    lineAt: () => ({ range: { end: body.length } }),
    offsetAt: (n) => n,
    getText: () => body,
  });
  const pre =
    "package demo;\nimport demo.util.ItemTransfer;\nclass Worker { int transfer(Inventory src, Inventory dst, int limit) { return ItemTransfer.";
  const source =
    'package demo.util; public class ItemTransfer { public static int move(Inventory src, Inventory dst, int limit) {return 0;} public static void pushItems(Inventory src) {} private static final String INTERNAL="SENTINEL"; }';
  const worker = doc(path.join(root, "demo", "Worker.java"), pre + ";}}"),
    target = doc(
      path.join(root, "demo", "util", "ItemTransfer.java"),
      source.replace("move(", "renamed("),
    );
  const ws = {
    isTrusted: true,
    textDocuments: [worker],
    getWorkspaceFolder: () => ({ uri: uri(root) }),
    onDidChangeTextDocument: listen("edit"),
    onDidOpenTextDocument: listen("open"),
    onDidCloseTextDocument: listen("close"),
    onDidSaveTextDocument: listen("save"),
    onDidChangeWorkspaceFolders: listen("folders"),
    createFileSystemWatcher: () => ({
      onDidCreate: listen("create"),
      onDidDelete: listen("delete"),
      onDidChange: listen("change"),
      dispose() {},
    }),
  };
  const w = {
    activeTextEditor: { document: worker },
    onDidChangeActiveTextEditor: listen("switch"),
  };
  await fs.writeFile(worker.uri.fsPath, worker.getText());
  await fs.writeFile(target.uri.fsPath, source);
  let on = false;
  const p = { protocol: "chat", mode: "fim", model: "fixture" };
  const index = require("../src/symbols").index(
    { workspace: ws, window: w, Uri: { file: uri } },
    { profile: p },
    () => ({ symbolContext: on }),
    () => false,
  );
  const wait = async () => {
    for (let i = 0; i < 100 && !snap(); i++)
      await new Promise((r) => setTimeout(r, 20));
  };
  t.after(() => index.dispose());
  const snap = () => index.snapshot(worker, pre, pre.length, false);
  const check = assert.ok;
  index.reset();
  check(!snap());
  on = true;
  index.reset();
  await wait();
  const first = snap();
  check(first);
  const ctx = {
    prefix: pre,
    suffix: ";}}",
    language: "java",
    symbols: first.symbols,
  };
  let body,
    requests = 0;
  const server = require("node:http").createServer(
    async (request, response) => {
      let raw = "";
      for await (const chunk of request) raw += chunk;
      requests++;
      body = JSON.parse(raw);
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({ choices: [{ text: "move(src, dst, limit)" }] }),
      );
    },
  );
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const result = await require("../src/api").complete(
    { ...p, url: "http://127.0.0.1:" + server.address().port },
    { symbolContext: true, timeout: 3, maxLines: 1 },
    ctx,
    new AbortController(),
  );
  assert.equal(result, "move(src, dst, limit)");
  assert.equal(body.prompt, expected + pre);
  assert.equal(body.suffix, ";}}");
  check(body.prompt.includes("move(") && !body.prompt.includes("SENTINEL"));
  const url = "http://127.0.0.1:" + server.address().port;
  const metrics = [];
  for (const fast of [false, true]) {
    for (const [protocol, fim] of [
      ["chat", true],
      ["chat", "prefix"],
      ["ollama", true],
    ]) {
      const long = { ...ctx, prefix: " ".repeat(5000) + pre };
      await require("../src/latency").measure(
        { ...p, url, protocol, fim },
        { fast, symbolContext: true, timeout: 3, maxLines: 1 },
        long,
        new AbortController(),
        (row) => metrics.push(row),
      );
      assert.equal(
        body[fim === "prefix" ? "prefix" : "prompt"],
        expected + long.prefix.slice(fast ? -1400 : -4000),
      );
      assert.equal(body.suffix, ctx.suffix);
      assert.doesNotMatch(
        JSON.stringify(body),
        /SENTINEL|INTERNAL|symbols|util[\\/]ItemTransfer/,
      );
    }
  }
  assert.equal(requests, 7);
  assert.doesNotMatch(
    JSON.stringify(metrics),
    /ItemTransfer|SENTINEL|INTERNAL|move/,
  );
  await require("../src/api").complete(
    { ...p, url },
    { symbolCurrent: () => false, symbolContext: true, timeout: 3 },
    ctx,
    new AbortController(),
  );
  assert.equal(requests, 7);
  events.change(uri("/root/unrelated.java"));
  check(first.current());
  ws.textDocuments.push(target);
  events.open(target);
  check(!first.current());
  await wait();
  check(
    snap().key !== first.key &&
      snap().symbols[0].members[0].includes("renamed"),
  );
  const second = snap();
  ws.isTrusted = false;
  check(!second.current() && !snap());
  ws.isTrusted = true;
  on = false;
  index.reset();
  check(!second.current() && !snap());
});

test("wildcard static imports, constructors, field visibility and generic arguments", () => {
  const cls =
    'package demo.util; public class ItemTransfer { public ItemTransfer(int n){} public int size; public static final int COUNT=secret(); public static <T> T read(@Flag(x="SENTINEL") final Map<String,T> items) {return null;} }';
  const all = declarations(cls, ref, false).members;
  assert.ok(all.includes("ItemTransfer(int n)"));
  assert.ok(all.includes("int size"));
  assert.deepEqual(declarations(cls, { ...ref, member: "*" }, false).members, [
    "static int COUNT",
    "static <T> T read(Map<String, T> items)",
  ]);
});
test("unsafe paths and unresolvable source roots are rejected", () => {
  const { allowed, candidates } = require("../src/symbols");
  const path = require("node:path");
  const root = path.resolve("fixture");
  for (const part of [
    "../other",
    "node_modules",
    "generated",
    "dist",
    ".hidden",
    "secrets",
    "vendor",
    "build",
  ])
    assert.equal(allowed(root, path.resolve(root, part, "x.ts")), false);
  assert.deepEqual(
    candidates(path.join(root, "other", "Worker.java"), info, ref),
    [],
  );
});

async function project(t, language, pre, files, excluded = () => false) {
  const path = require("node:path"),
    fs = require("node:fs/promises");
  const tmp = await fs.realpath(
    await fs.mkdtemp(path.join(require("node:os").tmpdir(), "tabloom-sym-")),
  );
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  const root = path.join(tmp, "workspace"),
    file = language === "java" ? "demo/Worker.java" : "src/app.ts";
  const uri = (fsPath) => ({ scheme: "file", fsPath, toString: () => fsPath });
  const suffix = ";}}";
  const doc = {
    languageId: language,
    uri: uri(path.join(root, file)),
    version: 1,
    lineCount: 1,
    lineAt: () => ({ range: { end: pre.length + suffix.length } }),
    offsetAt: (n) => n,
    positionAt: (n) => n,
    getText: (r) => (r ? (pre + suffix).slice(r.start, r.end) : pre + suffix),
  };
  for (const [name, body] of Object.entries({
    ...files,
    [file]: doc.getText(),
  })) {
    const dest = path.join(root, name);
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.writeFile(dest, body);
  }
  const listeners = {},
    on = (k) => (f) => {
      listeners[k] = f;
      return { dispose: () => delete listeners[k] };
    };
  const ws = {
    isTrusted: true,
    textDocuments: [doc],
    getWorkspaceFolder: () => ({ uri: uri(root) }),
    onDidChangeTextDocument: on("edit"),
    onDidOpenTextDocument: on("open"),
    onDidSaveTextDocument: on("save"),
    onDidCloseTextDocument: on("close"),
    onDidChangeWorkspaceFolders: on("folders"),
    onDidRenameFiles: on("rename"),
    createFileSystemWatcher: () => ({
      onDidCreate: on("create"),
      onDidChange: on("change"),
      onDidDelete: on("delete"),
      dispose() {},
    }),
  };
  const v = {
    workspace: ws,
    window: {
      activeTextEditor: { document: doc },
      onDidChangeActiveTextEditor: on("switch"),
    },
    Uri: { file: uri },
  };
  const conn = { profile: { mode: "fim", protocol: "chat", model: "fixture" } };
  const opt = { symbolContext: true, crossFile: true };
  const idx = require("../src/symbols").index(v, conn, () => opt, excluded);
  t.after(() => idx.dispose());
  const snap = (n = 4000) =>
    idx.snapshot(doc, pre.slice(-n), pre.length, false);
  const warm = async () => {
    idx.reset();
    for (let i = 0; i < 100; i++) {
      await new Promise((r) => setTimeout(r, 15));
      if (snap()) return snap();
    }
    assert.fail("expected warm index");
  };
  return { root, idx, doc, conn, ws, v, opt, snap, warm, listeners, uri };
}
test("index resolves semicolonless TS index binding outside trimmed prefix", async (t) => {
  const pre =
    "import {load as fetchLocal} from './lib'\n" +
    " ".repeat(6000) +
    "fetchLocal(";
  const ctx = await project(t, "typescript", pre, {
    "src/lib/index.ts":
      "export function load(id: string = 'SENTINEL'): number {return 1;}",
  });
  await ctx.warm();
  assert.equal(
    render(ctx.snap(1400).symbols),
    "// function fetchLocal(id: string): number;\n",
  );
});
test("deny cross-root, links, ignored targets and reads while disabled or untrusted", async (t) => {
  const fs = require("node:fs/promises"),
    path = require("node:path");
  const pre =
    "import A from './ok'; import B from './link'; import C from '../../escape'; import D from './deny'; import E from './nested'; A.go(); B.go(); C.go(); D.go(); E.go(); A.";
  const body = "export default class X {static go(){} }";
  const c = await project(
    t,
    "typescript",
    pre,
    {
      "src/ok.ts": body,
      "../escape.ts": body,
      "src/deny.ts": body,
      "src/nested.ts": body,
    },
    (d) => d.fileName?.endsWith("deny.ts"),
  );
  const { root, ws, opt, idx } = c;
  if (process.platform === "win32") {
    // Directory junctions exercise canonical paths without requiring Developer Mode.
    const outside = path.join(root, "../outside");
    await fs.mkdir(outside);
    await fs.writeFile(path.join(outside, "index.ts"), body);
    await fs.symlink(outside, path.join(root, "src/link"), "junction");
  } else {
    await fs.symlink(path.join(root, "../escape.ts"), path.join(root, "src/link.ts"));
  }
  ws.getWorkspaceFolder = (u) => ({
    uri: c.uri(
      u.fsPath.endsWith("nested.ts") ? path.join(root, "src/nested") : root,
    ),
  });
  const open = t.mock.method(fs, "open");
  opt.symbolContext = false;
  idx.reset();
  await new Promise((r) => setTimeout(r, 130));
  opt.symbolContext = true;
  ws.isTrusted = false;
  idx.reset();
  await new Promise((r) => setTimeout(r, 130));
  assert.equal(open.mock.callCount(), 0);
  ws.isTrusted = true;
  const result = await c.warm();
  assert.deepEqual(
    result.symbols.map((x) => x.name),
    ["A"],
  );
  assert.deepEqual(
    open.mock.calls.map((x) => x.arguments[0]),
    [path.join(root, "src/ok.ts")],
  );
  c.listeners.rename({
    files: [
      {
        oldUri: c.uri(path.join(root, "src/ok.ts")),
        newUri: c.uri(path.join(root, "src/new.ts")),
      },
    ],
  });
  assert.equal(result.current(), false);
});
test("same-package access, ambiguous stars and truncated comment boundaries", async (t) => {
  const pre =
    "package demo; import one.*; import two.*; class Worker { /*" +
    " ".repeat(1700) +
    "*/ Choice a; Local.";
  const c = await project(t, "java", pre, {
    "demo/Local.java": "package demo; class Local { static int count; }",
    "one/Choice.java": "package one; public class Choice {public int first;}",
    "two/Choice.java": "package two; public class Choice {public int second;}",
  });
  const result = await c.warm();
  assert.equal(
    render(result.symbols),
    "// class Local { static int count; }\n",
  );
  assert.equal(c.snap(1400), undefined);
  c.v.window.activeTextEditor = undefined;
  assert.equal(result.current(), false);
});

function provider(t, run) {
  const doc = {
    languageId: "java",
    version: 1,
    uri: { scheme: "file", toString: () => "file:///fixture.java" },
    offsetAt: (x) => x,
    positionAt: (x) => x,
    getText: (r) => (prefix + ";}}").slice(r.start, r.end),
  };
  let prefix = worker;
  const v = {
    workspace: { isTrusted: true },
    window: { activeTextEditor: { document: doc } },
    commands: { executeCommand() {} },
    InlineCompletionItem: class {
      constructor(insertText) {
        this.insertText = insertText;
      }
    },
    Range: class {
      constructor(start, end) {
        this.start = start;
        this.end = end;
      }
    },
  };
  const conn = {
    profile: { mode: "fim", protocol: "chat", model: "fixture", fast: true },
  };
  const subscriptions = [];
  const memory = require("../src/cache").completionCache(
    v,
    subscriptions,
    conn,
    () => false,
    run,
  );
  const opt = {
    prefix: 4000,
    suffix: 1000,
    maxTokens: 96,
    maxLines: 1,
    symbolContext: true,
    delay: 0,
    stream: true,
    auto: true,
  };
  let key = "move";
  const symbols = {
    snapshot() {
      const saved = key;
      return {
        key: saved,
        symbols: [
          { name: "ItemTransfer", members: ["static int " + saved + "()"] },
        ],
        current: () => saved === key && opt.symbolContext,
      };
    },
  };
  const ui = { waiting() {}, render() {} };
  const { provider } = require("../src/scheduler").scheduler(v, subscriptions, {
    memory,
    symbols,
    conn,
    options: () => opt,
    config: () => ({ get: () => true }),
    excluded: () => false,
    run,
    usage: { start() {} },
    ui,
  });
  t.after(() => subscriptions.reverse().forEach((d) => d.dispose()));
  const ask = async () => {
    const items = await provider.provideInlineCompletionItems(
      doc,
      prefix.length,
      { triggerKind: 1 },
      { onCancellationRequested: () => ({ dispose() {} }) },
    );
    assert.equal(ui.failure, "");
    return items.map((x) => x.insertText);
  };
  return {
    ask,
    memory,
    opt,
    v,
    conn,
    rename: (k) => (key = k),
    type: (s) => {
      prefix += s;
      doc.version++;
    },
  };
}
test("recent and incremental caches respect dependency revisions", async (t) => {
  let calls = 0;
  const h = provider(t, async (p, opt, input) => {
    calls++;
    return input.symbols[0].members[0].split(" ").at(-1);
  });
  assert.deepEqual(await h.ask(), ["move()"]);
  assert.deepEqual(await h.ask(), ["move()"]);
  assert.equal(calls, 1);
  h.rename("moved");
  assert.deepEqual(await h.ask(), ["moved()"]);
  h.type("m");
  assert.deepEqual(await h.ask(), ["oved()"]);
  assert.equal(calls, 2);
  h.rename("map");
  assert.deepEqual(await h.ask(), ["map()"]);
  assert.equal(calls, 3);
});
for (const action of ["rename", "disable", "switch", "pause", "untrust"]) {
  test("late stream cannot refill caches after " + action, async (t) => {
    const started = Promise.withResolvers(),
      release = Promise.withResolvers();
    const h = provider(t, async (p, opt) => {
      started.resolve();
      await release.promise;
      opt.onPartial("stale");
      return "stale()";
    });
    const request = h.ask();
    await started.promise;
    if (action === "rename") h.rename("changed");
    if (action === "disable") h.opt.symbolContext = false;
    if (action === "switch") h.v.window.activeTextEditor = undefined;
    if (action === "pause") h.conn.paused = true;
    if (action === "untrust") h.v.workspace.isTrusted = false;
    release.resolve();
    assert.deepEqual(await request, []);
    assert.equal(h.memory.cache, undefined);
  });
}
test("active stream refresh does not deliver a stale partial after rename", async (t) => {
  const release = Promise.withResolvers();
  let calls = 0;
  const h = provider(t, async (p, opt) => {
    if (++calls === 1) {
      opt.onPartial("old");
      await release.promise;
      return "old()";
    }
    return "fresh()";
  });
  assert.deepEqual(await h.ask(), ["old"]);
  h.rename("fresh");
  const next = h.ask();
  release.resolve();
  assert.deepEqual(await next, ["fresh()"]);
  assert.equal(calls, 2);
});

test("division, regular expressions, nested templates and JSX in both documents", async (t) => {
  const code =
    "const n = total / count; const r = /[}/]SENTINEL\\/x/g; " +
    "const label = `hello ${flag ? `inner ${ {x:/[}]/}.x }` : 'x'}`; " +
    "const view = <div><Input value={n / 2} /></div>;";
  const pre = "import {render as draw} from './view'; " + code + "draw(";
  const c = await project(t, "typescriptreact", pre, {
    "src/view.tsx":
      "export function render(value: number, title = `SENTINEL`): JSX.Element {" +
      code +
      "return <span>{label}</span>;}",
  });
  const s = await c.warm();
  assert.equal(
    render(s.symbols),
    "// function draw(value: number, title): JSX.Element;\n",
  );
  assert.doesNotMatch(JSON.stringify(s.symbols), /SENTINEL|hello|Input/);
  assert.equal(scan("const x=`unterminated", false), undefined);
  assert.equal(scan("const x=/unterminated", false), undefined);
});
test("Windows drive case and cross-drive containment", () => {
  const { allowed, samePath } = require("../src/symbolPaths");
  const win = require("node:path").win32;
  assert.equal(samePath("c:/Users/DEV/app", "C:/Users/dev/app", win), true);
  assert.equal(
    allowed("c:/Users/dev/app", "C:/Users/dev/app/src/a.ts", win),
    true,
  );
  assert.equal(
    allowed("c:/Users/dev/app", "D:/Users/dev/app/src/a.ts", win),
    false,
  );
  assert.equal(
    allowed("c:/Users/dev/app", "C:/Users/dev/app2/src/a.ts", win),
    false,
  );
});
test("linked root and internal links work without following links outside or into ignored directories", async (t) => {
  const fs = require("node:fs/promises"),
    p = require("node:path");
  const src = "export default class A { static ok(){} }";
  const c = await project(
    t,
    "typescript",
    "import A from './a'; import B from './b'; import C from './c'; A.go(); B.go(); C.",
    { "src/real.ts": src, "../escape.ts": src, "node_modules/b.ts": src },
  );
  const linked = p.join(c.root, "../linked");
  await fs.symlink(c.root, linked, "junction");
  for (const [name, dest] of [
    ["a", "src/real.ts"],
    ["b", "node_modules/b.ts"],
    ["c", "../escape.ts"],
  ]) {
    if (process.platform === "win32") {
      const target = p.join(c.root, dest, "..", "junction-" + name);
      await fs.mkdir(target);
      await fs.writeFile(p.join(target, "index.ts"), src);
      await fs.symlink(target, p.join(c.root, "src", name), "junction");
    } else {
      await fs.symlink(p.join(c.root, dest), p.join(c.root, "src", name + ".ts"));
    }
  }
  c.doc.uri = c.uri(p.join(linked, "src/app.ts"));
  c.ws.getWorkspaceFolder = () => ({ uri: c.uri(linked) });
  const open = t.mock.method(fs, "open");
  assert.deepEqual(
    (await c.warm()).symbols.map((s) => s.name),
    ["A"],
  );
  assert.deepEqual(
    open.mock.calls.map((x) => x.arguments[0]),
    [p.join(c.root, process.platform === "win32" ? "src/junction-a/index.ts" : "src/real.ts")],
  );
});
test("local alias and barrel use only verified definition locations, never provider text", async (t) => {
  const path = require("node:path");
  const pre =
    "import {foo as load} from '@/lib'; import {bar} from './index'; import {bad} from '~/outside'; load(); bad(); bar(";
  const c = await project(t, "typescript", pre, {
    "src/index.ts": "export * from './ops';",
    "src/ops.ts": "export function foo(x: number) {} export function bar() {}",
    "../bad.ts": "export function bad() {}",
  });
  let count = 0;
  c.v.commands = {
    executeCommand: async (name, uri, pos) => {
      count++;
      assert.equal(name, "vscode.executeDefinitionProvider");
      assert.equal(uri, c.doc.uri);
      assert.match(pre.slice(pos), /^(foo|bar|bad)/);
      return [
        {
          targetUri: c.uri(
            path.join(
              c.root,
              pre.startsWith("bad", pos) ? "../bad.ts" : "src/ops.ts",
            ),
          ),
          text: "SENTINEL",
        },
      ];
    },
  };
  const s = await c.warm();
  assert.equal(count, 3);
  assert.equal(
    render(s.symbols),
    "// function bar();\n// function load(x: number);\n",
  );
  c.snap();
  assert.equal(count, 3);
});

test("React client directives, text quotes and arrow components keep real parameter names", () => {
  const t = scan(
    "'use client'; import Widget from './widget'; const el=<Widget />;",
    false,
  );
  assert.equal(imports(t.tokens, false).refs[0].name, "Widget");
  const js =
    "import React from 'react'\nexport const Widget = (props: Props, count=2) => <div>don't leak SENTINEL <i>{props.title}</i></div>;";
  assert.equal(
    render([
      declarations(
        js,
        { name: "Card", path: "./widget", exported: "Widget" },
        false,
      ),
    ]),
    "// function Card(props: Props, count);\n",
  );
});
test("revocation while a definition request is pending drops the response before reading", async (t) => {
  const fs = require("node:fs/promises"),
    path = require("node:path");
  const c = await project(t, "typescript", "import {foo} from '@/foo'; foo(", {
    "src/foo.ts": "export function foo(){}",
  });
  const started = Promise.withResolvers(),
    pending = Promise.withResolvers();
  c.v.commands = {
    executeCommand() {
      started.resolve();
      return pending.promise;
    },
  };
  const open = t.mock.method(fs, "open");
  c.idx.reset();
  await started.promise;
  c.opt.symbolContext = false;
  c.idx.reset();
  pending.resolve([{ uri: c.uri(path.join(c.root, "src/foo.ts")) }]);
  await new Promise((r) => setImmediate(r));
  assert.equal(c.snap(), undefined);
  assert.equal(open.mock.callCount(), 0);
});
test("only the granted root installs a watcher and switching back rewarms", async (t) => {
  const fs = require("node:fs/promises"),
    path = require("node:path");
  const c = await project(t, "typescript", "import {foo} from './foo'; foo(", {
    "src/foo.ts": "export function foo(){}",
  });
  const create = t.mock.method(c.ws, "createFileSystemWatcher");
  const open = t.mock.method(fs, "open");
  c.opt.symbolContext = false;
  c.idx.reset();
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(create.mock.callCount(), 0);
  assert.equal(open.mock.callCount(), 0);
  c.opt.symbolContext = true;
  c.listeners.switch();
  for (let i = 0; i < 100 && !c.snap(); i++)
    await new Promise((r) => setTimeout(r, 15));
  const first = c.snap();
  assert.ok(first);
  c.opt.symbolContext = false;
  c.v.window.activeTextEditor.document = {
    ...c.doc,
    uri: c.uri(path.resolve(c.root, "..", "other", "app.ts")),
  };
  c.listeners.switch();
  assert.equal(first.current(), false);
  assert.equal(create.mock.callCount(), 1);
  c.v.window.activeTextEditor.document = c.doc;
  c.opt.symbolContext = true;
  c.listeners.switch();
  assert.equal(create.mock.callCount(), 2);
});

test("TypeScript ESM .js specifiers resolve source files with exact JS precedence", async (t) => {
  const c = await project(t, "typescript",
    "import { cost } from './prices.js'; import { tax } from './tax.js'; tax(); cost(",
    {
      "src/prices.ts": "export function cost(total: number) {}",
      "src/tax.js": "export function tax(actual) {}",
      "src/tax.ts": "export function tax(shadow: number) {}",
    });
  const text = render((await c.warm()).symbols);
  assert.match(text, /cost\(total: number\)/);
  assert.match(text, /tax\(actual\)/);
  assert.doesNotMatch(text, /shadow/);
});
