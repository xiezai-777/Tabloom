"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const { scan, imports, declarations, render } = require("./declarations");
const { isFim } = require("./modes");
const MAX_SOURCE = 192 * 1024;
const MAX_FILES = 96;
const MAX_REFS = 48;
const languages = {
  java: "java",
  ts: "typescript",
  tsx: "typescriptreact",
  js: "javascript",
  jsx: "javascriptreact",
};
function candidates(file, info, ref) {
  let base = path.dirname(file);
  if (!ref.path) {
    for (const seg of info.pkg ? info.pkg.split(".").reverse() : []) {
      if (path.basename(base) !== seg) return [];
      base = path.dirname(base);
    }
    return [path.join(base, ...ref.pkg.split("."), ref.name + ".java")];
  }
  if (ref.path.includes("//")) return [];
  const p = path.resolve(base, ref.path);
  if (/\.[jt]sx?$/.test(p)) return [p];
  const exts = [".ts", ".tsx", ".js", ".jsx"];
  return [p, path.join(p, "index")].flatMap((x) => exts.map((e) => x + e));
}
function allowed(root, file) {
  const rel = path.relative(root, file);
  return (
    rel &&
    !path.isAbsolute(rel) &&
    !rel
      .split(path.sep)
      .some((x) =>
        /^(?:\.|node_modules$|vendor$|target$|build$|out$|dist$|coverage$|generated|bin$|deps$|(?:secrets?|credentials|id_rsa|id_ed25519|private[-_]?key)(?:[._-]|$))|(?:\.min|\.generated)\./i.test(
          x,
        ),
      )
  );
}
function index(v, conn, options, excluded) {
  const { workspace: ws, window: w } = v;
  let generation = 0,
    state,
    timer,
    watcher,
    disposed = false;
  const listeners = [];
  const active = () => w.activeTextEditor?.document;
  const enabled = () =>
    !disposed &&
    ws.isTrusted &&
    !conn.paused &&
    conn.profile &&
    isFim(conn.profile) &&
    options().symbolContext;
  const valid = (d) =>
    d &&
    !d.isClosed &&
    d.uri.scheme === "file" &&
    !d.uri.authority &&
    Object.values(languages).includes(d.languageId) &&
    !excluded(d, options());
  // Serialize reads across canceled generations. Source text lives only in warm().
  let pending = Promise.resolve();
  function schedule(clear = true) {
    clearTimeout(timer);
    const id = ++generation;
    if (clear) state = undefined;
    if (!enabled() || !valid(active())) {
      state = undefined;
      return;
    }
    timer = setTimeout(() => {
      pending = pending.then(() => warm(id)).catch(() => {});
    }, 90);
  }
  async function warm(id) {
    const doc = active(),
      profile = conn.profile,
      version = doc?.version;
    const live = () =>
      generation === id &&
      doc === active() &&
      doc?.version === version &&
      profile === conn.profile &&
      enabled() &&
      valid(doc);
    if (!live() || doc.lineCount > 16000) return;
    const folder = ws.getWorkspaceFolder(doc.uri);
    if (!folder || folder.uri.scheme !== "file" || folder.uri.authority) return;
    const root = folder.uri.fsPath,
      file = doc.uri.fsPath;
    if (
      !allowed(root, file) ||
      doc.offsetAt(doc.lineAt(doc.lineCount - 1).range.end) > MAX_SOURCE
    )
      return;
    const java = doc.languageId === "java";
    const source = doc.getText();
    const data = scan(source, java);
    const info = data && imports(data.tokens, java);
    if (!info || info.refs.length > MAX_REFS) {
      state = undefined;
      return;
    }
    const plan = JSON.stringify(info);
    if (
      state?.doc === doc &&
      state.plan === plan &&
      state.profile === profile
    ) {
      state.version = version;
      state.spans = data.spans;
      state.headerEnd = data.headerEnd;
      state.length = source.length;
      return;
    }
    state = undefined;
    if (
      (await fs.realpath(root)) !== root ||
      !live() ||
      (await fs.realpath(file)) !== file ||
      !live()
    )
      return;
    const deps = new Set(),
      groups = new Map(),
      conflicts = new Set(),
      cache = new Map();
    let remaining = 2 * 1024 * 1024;
    async function read(target) {
      if (!live() || !allowed(root, target)) return;
      const uri = v.Uri.file(target);
      if (ws.getWorkspaceFolder(uri)?.uri.toString() !== folder.uri.toString())
        return;
      const open = ws.textDocuments.find(
        (d) => d.uri.toString() === uri.toString(),
      );
      const languageId = languages[path.extname(target).slice(1)];
      if (
        !languageId ||
        excluded({ languageId, uri, fileName: target }, options()) ||
        (open && (!valid(open) || open.languageId !== languageId))
      )
        return;
      if ((await fs.realpath(target)) !== target || !live()) return;
      const st = await fs.lstat(target);
      if (!st.isFile() || st.size > MAX_SOURCE || !live()) return;
      if (open) {
        if (open.lineCount > 16000) return;
        const length = open.offsetAt(open.lineAt(open.lineCount - 1).range.end);
        if (length > MAX_SOURCE || length > remaining) return;
        remaining -= length;
        return open.getText();
      }
      if (st.size > remaining) return;
      remaining -= st.size;
      const handle = await fs.open(target, "r");
      try {
        const check = await handle.stat();
        if (
          !live() ||
          check.dev !== st.dev ||
          check.ino !== st.ino ||
          check.size !== st.size ||
          (await fs.realpath(target)) !== target ||
          !live()
        )
          return;
        const buf = Buffer.alloc(check.size + 1);
        const { bytesRead } = await handle.read(buf);
        if (bytesRead === check.size) return buf.toString("utf8", 0, bytesRead);
      } finally {
        await handle.close();
      }
    }
    const loading = { doc, profile, deps };
    state = loading;
    const origins = new Map();
    for (const ref of info.refs) {
      if (!ref.implicit) {
        const origin = ref.path
          ? JSON.stringify([ref.path, ref.exported])
          : ref.pkg;
        if (origins.has(ref.name) && origins.get(ref.name) !== origin)
          conflicts.add(ref.name);
        origins.set(ref.name, origin);
      }
      for (const target of candidates(file, info, ref)) {
        if (!live()) return;
        if (target === file || !allowed(root, target)) continue;
        deps.add(target);
        if (deps.size > MAX_FILES) {
          state = undefined;
          return;
        }
        if (!cache.has(target))
          cache.set(target, await read(target).catch(() => undefined));
        const src = cache.get(target);
        if (!src || !live()) continue;
        let item;
        try {
          item = declarations(src, ref, info.pkg === ref.pkg);
        } catch {
          item = undefined;
        }
        if (!item) {
          if (ref.path) break;
          continue;
        }
        const old = groups.get(ref.name);
        if (old && (old.target !== target || old.exported !== ref.exported))
          conflicts.add(ref.name);
        else if (old) {
          old.item.members.push(...item.members);
          if (ref.member) old.bindings.add(ref.member);
        } else
          groups.set(ref.name, {
            target,
            item,
            exported: ref.exported,
            bindings: new Set(ref.member ? [ref.member] : []),
          });
        if (ref.path) break;
      }
    }
    for (const key of conflicts) groups.delete(key);
    if (live())
      state = {
        ...loading,
        version,
        plan,
        spans: data.spans,
        headerEnd: data.headerEnd,
        length: source.length,
        groups,
        id,
      };
  }
  function snapshot(doc, prefix, offset, fast) {
    const s = state;
    if (
      !s?.groups ||
      s.doc !== doc ||
      s.version !== doc.version ||
      s.profile !== conn.profile ||
      !enabled() ||
      active() !== doc ||
      !valid(doc)
    )
      return;
    const before = fast ? prefix.slice(-1400) : prefix;
    const cut = offset - before.length;
    // Never rank names found only in imports, comments or strings.
    let code = "",
      from = Math.max(cut, s.headerEnd);
    for (const [a, b] of s.spans) {
      if (a >= offset) break;
      if (b <= cut) continue;
      if (a < cut || b > offset) return;
      if (a > from) code += before.slice(from - cut, a - cut) + " ";
      from = Math.max(from, b);
    }
    if (from < offset) code += before.slice(from - cut);
    const words = code.match(/[A-Za-z_$][\w$]*/g) || [];
    const receiver = code.match(/(?:^|[^\w$])([\w$]+)\s*\.\s*[\w$]*$/)?.[1];
    const list = [];
    for (const [name, { item, bindings }] of s.groups) {
      let rank = words.lastIndexOf(name);
      for (const member of bindings)
        rank = Math.max(rank, words.lastIndexOf(member));
      if (
        bindings.has("*") &&
        item.members.some((m) =>
          words.includes(m.split("(")[0].split(" ").at(-1)),
        )
      )
        rank++;
      if (rank < 0) continue;
      if (name === receiver) rank = Infinity;

      const instance =
        receiver &&
        words.some((word, i) => word === name && words[i + 1] === receiver);
      if (instance && receiver !== name) rank = Number.MAX_SAFE_INTEGER;
      if (instance || receiver === name) {
        const prefer = (m) =>
          Number(m.startsWith("static ") === (receiver === name));
        list.push({
          rank,
          item: {
            ...item,
            members: [...item.members].sort((a, b) => prefer(b) - prefer(a)),
          },
        });
      } else list.push({ rank, item });
    }
    const version = doc.version;
    const symbols = list.sort((a, b) => b.rank - a.rank).map((x) => x.item);
    const hint = render(symbols, fast);
    if (!hint) return;
    return {
      symbols,
      key: JSON.stringify([s.id, hint]),
      current: () =>
        state === s &&
        enabled() &&
        s.profile === conn.profile &&
        active() === doc &&
        valid(doc) &&
        doc.version === version,
    };
  }
  // Simple member typing changes neither imports nor lexical boundaries.
  // Rebuild asynchronously for edits that can introduce new type names.
  function edited({ document, contentChanges }) {
    if (document !== active()) return changed(document.uri);
    const c = contentChanges?.length === 1 && contentChanges[0];
    if (
      state?.groups &&
      state.doc === document &&
      document.version === state.version + 1 &&
      c &&
      c.rangeLength === 0 &&
      c.rangeOffset > state.headerEnd &&
      state.length + c.text.length <= MAX_SOURCE &&
      /^[a-z0-9_.$]+$/.test(c.text) &&
      !state.spans.some(([, b]) => b >= c.rangeOffset)
    ) {
      state.length += c.text.length;
      state.version = document.version;
      return;
    }
    schedule(!state?.groups);
  }
  function changed(uri) {
    if (
      uri &&
      (state?.deps.has(uri.fsPath) || active()?.uri.fsPath === uri.fsPath)
    )
      schedule();
  }
  function reset() {
    watcher?.dispose();
    watcher = undefined;
    for (const l of listeners.splice(0)) l.dispose();
    schedule();
    if (!enabled()) return;
    listeners.push(
      w.onDidChangeActiveTextEditor(() => schedule()),
      ws.onDidChangeTextDocument(edited),
      ws.onDidOpenTextDocument((d) => changed(d.uri)),
      ws.onDidSaveTextDocument((d) => changed(d.uri)),
      ws.onDidCloseTextDocument((d) => changed(d.uri)),
      ws.onDidChangeWorkspaceFolders(reset),
    );
    if (ws.onDidRenameFiles)
      listeners.push(
        ws.onDidRenameFiles((e) => {
          for (const f of e.files) {
            changed(f.oldUri);
            changed(f.newUri);
          }
        }),
      );
    watcher = ws.createFileSystemWatcher("**/*.{java,ts,tsx,js,jsx}");
    watcher.onDidCreate(changed);
    watcher.onDidDelete(changed);
    watcher.onDidChange(changed);
  }
  const trust = ws.onDidGrantWorkspaceTrust?.(reset);
  return {
    reset,
    snapshot,
    dispose() {
      disposed = true;
      trust?.dispose();
      reset();
    },
  };
}
module.exports = { index, candidates, allowed };
