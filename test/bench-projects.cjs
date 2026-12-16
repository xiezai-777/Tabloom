"use strict";
// Offline workload. Exercise the actual warmup, dependency checks and snapshot code.
const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: wait } = require("node:timers/promises");
const { index, allowed } = require("../src/symbols");
const { scan, imports } = require("../src/declarations");
const uri = (fsPath) => ({ fsPath, scheme: "file", toString: () => fsPath });
const listen = () => ({ dispose() {} });
const noop = () => {};
function distribution(a) {
  const sorted = a.toSorted((x, y) => x - y);
  return [0.5, 0.95].map((q) =>
    sorted.length ? Number(sorted[Math.ceil(sorted.length * q) - 1].toFixed(4)) : null,
  );
}
async function bench(root, languageId) {
  root = fs.realpathSync(root);
  const java = languageId === "java";
  const files = fs
    .readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile() && d.name.endsWith(java ? ".java" : ".ts"))
    .map((d) => path.join(d.parentPath, d.name))
    .filter((f) => allowed(root, f))
    .sort();
  const samples = [];
  for (const f of files) {
    if (fs.statSync(f).size > 192 * 1024) continue;
    const source = fs.readFileSync(f, "utf8");
    const data = scan(source, java);
    const info = data && imports(data.tokens, java, false, data.offsets);
    if (!info?.refs.length || info.refs.length > 48) continue;
    const offsets = info.refs
      .filter((ref) =>
        java
          ? ref.pkg.startsWith("org.springframework.") && !ref.implicit
          : ref.path.startsWith("."),
      )
      .map((ref) => {
        const start = source.lastIndexOf(ref.name + ".");
        return start < 0 ? -1 : start + ref.name.length + 1;
      })
      .filter((offset) => offset > data.headerEnd);
    if (offsets.length)
      samples.push({ f, source, offset: Math.max(...offsets) });
  }
  const n = Math.min(100, samples.length);
  const cold = [],
    hot = [];
  const misses = [];
  const conn = { profile: { protocol: "chat", mode: "fim", model: "offline" } };
  for (let i = 0; i < n; i++) {
    const { f, source, offset } = samples[Math.floor((i * samples.length) / n)];
    const doc = {
      uri: uri(f),
      languageId,
      version: 1,
      lineCount: source.split("\n").length,
      lineAt: () => ({ range: { end: source.length } }),
      offsetAt: (x) => x,
      positionAt: (x) => x,
      getText: () => source,
    };
    const workspace = {
      isTrusted: true,
      textDocuments: [doc],
      getWorkspaceFolder: () => ({ uri: uri(root) }),
      onDidChangeTextDocument: listen,
      onDidOpenTextDocument: listen,
      onDidCloseTextDocument: listen,
      onDidSaveTextDocument: listen,
      createFileSystemWatcher: () => ({
        onDidCreate: noop,
        onDidDelete: noop,
        onDidChange: noop,
        dispose: noop,
      }),
    };
    const v = {
      window: { activeTextEditor: { document: doc } },
      workspace,
      Uri: { file: uri },
    };
    const idx = index(
      v,
      conn,
      () => ({ symbolContext: true }),
      () => false,
    );
    const prefix = source.slice(Math.max(0, offset - 4000), offset);
    const snap = () => idx.snapshot(doc, prefix, offset, false, 1200);
    const start = performance.now();
    idx.reset();
    let hit;
    while (performance.now() - start < 600 && !(hit = snap())) await wait(3);
    if (hit) {
      cold.push(performance.now() - start);
      for (let j = 0; j < 30; j++) {
        const t = performance.now();
        snap();
        hot.push(performance.now() - t);
      }
    } else misses.push(path.relative(root, f));
    idx.dispose();
  }
  console.log(
    JSON.stringify({
      languageId,
      files: files.length,
      eligible: samples.length,
      n,
      hits: cold.length,
      cold: distribution(cold),
      hot: distribution(hot),
      misses,
    }),
  );
}
(async () => {
  await bench(process.argv[2], "java");
  await bench(process.argv[3], "typescript");
})();
