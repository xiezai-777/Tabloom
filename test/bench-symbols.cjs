"use strict";
// Offline only. Use a synthetic workspace and a loopback completion server.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const http = require("node:http");
const { setTimeout: sleep } = require("node:timers/promises");
const { index } = require("../src/symbols");
const { scheduler } = require("../src/scheduler");
const { completionCache } = require("../src/cache");
const { measure } = require("../src/latency");
const { settings } = require("../src/settings");
const props = require("../package.json").contributes.configuration.properties;
function stats(values) {
  const sorted = values.toSorted((a, b) => a - b);
  return [0.5, 0.95].map((q) =>
    Number(sorted[Math.ceil(sorted.length * q) - 1].toFixed(4)),
  );
}
async function run() {
  const root = await fs.realpath(
    await fs.mkdtemp(path.join(require("node:os").tmpdir(), "tabloom-bench-")),
  );
  const uri = (fsPath) => ({ scheme: "file", fsPath, toString: () => fsPath });
  const prefix =
    "package demo;\nimport demo.util.ItemTransfer;\nclass Worker { int transfer(Inventory src, Inventory dst, int limit) { return ItemTransfer.";
  const suffix = ";\n}}";
  const doc = {
    uri: uri(path.join(root, "demo", "Worker.java")),
    version: 1,
    languageId: "java",
    lineCount: 3,
    lineAt: () => ({ range: { end: prefix.length + suffix.length } }),
    positionAt: (n) => n,
    offsetAt: (n) => n,
    getText: (r) =>
      r ? (prefix + suffix).slice(r.start, r.end) : prefix + suffix,
  };
  const mockEvent = () => ({ dispose() {} });
  let on = false,
    requests = 0,
    extra = 0;
  const config = {
    get: (k) =>
      k === "symbolContext"
        ? on
        : k === "stream" || k === "adaptive"
          ? false
          : props["tabloom." + k]?.default,
  };
  const ws = {
    isTrusted: true,
    textDocuments: [doc],
    getWorkspaceFolder: () => ({ uri: uri(root) }),
    getConfiguration: () => config,
    onDidChangeTextDocument: mockEvent,
    onDidOpenTextDocument: mockEvent,
    onDidCloseTextDocument: mockEvent,
    onDidSaveTextDocument: mockEvent,
    onDidChangeWorkspaceFolders: mockEvent,
    createFileSystemWatcher: () => ({
      onDidChange: mockEvent,
      onDidCreate: mockEvent,
      onDidDelete: mockEvent,
      dispose() {},
    }),
  };
  const v = {
    workspace: ws,
    window: {
      activeTextEditor: { document: doc },
      onDidChangeActiveTextEditor: mockEvent,
    },
    Uri: { file: uri },
    commands: { executeCommand() {} },
    Range: class {
      constructor(start, end) {
        this.start = start;
        this.end = end;
      }
    },
    InlineCompletionItem: class {
      constructor(insertText) {
        this.insertText = insertText;
      }
    },
  };
  const subs = [];
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    requests++;
    assert.equal(body.suffix, suffix);
    assert.equal(body.prompt.endsWith(prefix), true);
    assert.doesNotMatch(raw, /SENTINEL|INTERNAL|symbols/);
    extra = body.prompt.length - prefix.length;
    if (on)
      assert.match(
        body.prompt,
        /^\/\/ class ItemTransfer \{ static int move\(Inventory src, Inventory dst, int limit\); static void pushItems\(Inventory src\); \}\n/,
      );
    else assert.equal(extra, 0);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ text: "move(src, dst, limit)" }] }));
  });
  try {
    await fs.mkdir(path.join(root, "demo", "util"), { recursive: true });
    await fs.writeFile(doc.uri.fsPath, doc.getText());
    await fs.writeFile(
      path.join(root, "demo", "util", "ItemTransfer.java"),
      'package demo.util; import demo.Inventory; public class ItemTransfer {public static int move(Inventory src, Inventory dst, int limit){return 0;} public static void pushItems(Inventory src){} private static final String INTERNAL="SENTINEL";}',
    );
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const conn = {
      profile: {
        protocol: "chat",
        mode: "fim",
        model: "fixture",
        url: "http://127.0.0.1:" + server.address().port,
      },
    };
    const { options, excluded } = settings(v, ws);
    const symbols = index(v, conn, options, excluded);
    subs.push(symbols);
    const send = (p, opt, ctx, ctrl) => measure(p, opt, ctx, ctrl, () => {});
    const memory = completionCache(v, subs, conn, excluded, send);
    const ui = { waiting() {}, render() {} };
    const completion = scheduler(v, subs, {
      conn,
      symbols,
      options,
      excluded,
      config: () => config,
      usage: { start() {} },
      ui,
      memory,
      run: send,
    });
    const snap = () => symbols.snapshot(doc, prefix, prefix.length, false);
    for (on of [false, true]) {
      completion.clear();
      const start = performance.now();
      symbols.reset();
      if (on) {
        while (!snap() && performance.now() - start < 3000) await sleep(2);
        assert.ok(snap());
      }
      const coldMs = performance.now() - start;
      const hot = [],
        visible = [];
      for (let i = 0; i < 3000; i++) {
        const now = performance.now();
        if (on) snap();
        hot.push(performance.now() - now);
      }
      const before = requests;
      for (let i = 0; i < 31; i++) {
        memory.clear();
        const now = performance.now();
        const items = await completion.provider.provideInlineCompletionItems(
          doc,
          prefix.length,
          { triggerKind: 0 },
          { onCancellationRequested: mockEvent },
        );
        if (i) visible.push(performance.now() - now);
        assert.equal(items[0]?.insertText, "move(src, dst, limit)", ui.failure);
      }
      assert.equal(requests - before, 31);
      console.log({
        on,
        coldMs: Number(coldMs.toFixed(2)),
        snapshotMs: stats(hot),
        providerMs: stats(visible),
        extra,
        requests: requests - before,
      });
    }
  } finally {
    for (const sub of subs.reverse()) sub.dispose();
    server.close();
    await fs.rm(root, { recursive: true, force: true });
  }
}
run().catch((e) => {
  console.error(e.name, e.code || "benchmark failed");
  process.exitCode = 1;
});
