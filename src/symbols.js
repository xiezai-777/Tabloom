// @ts-check
"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const { scan, imports, declarations, render } = require("./declarations");
const {
  isLspLanguage,
  extensionRegex,
  scanDocument,
  localCandidates,
  extractDeclarations,
} = require("./lspSymbols");
const { isFim } = require("./modes");
const {
  allowed,
  samePath,
  definition,
  typeDefinition,
  documentSymbols,
} = require("./symbolPaths");

const MAX_SOURCE = 192 * 1024;
const MAX_FILES = 96;
const MAX_REFS = 48;
const MAX_LSP_QUERIES = 8;
const LSP_CONCURRENCY = 4;
const MAX_DOC_SYMBOLS = 4;

const LANGUAGES = {
  java: "java",
  ts: "typescript",
  tsx: "typescriptreact",
  js: "javascript",
  jsx: "javascriptreact",
  py: "python",
  go: "go",
  rs: "rust",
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
  const targetPath = path.resolve(base, ref.path);
  // A TypeScript ESM import may name the emitted .js file.
  if (/\.tsx?$/.test(file) && targetPath.endsWith(".js")) {
    const stem = targetPath.slice(0, -3);
    return [targetPath, stem + ".ts", stem + ".tsx"];
  }
  if (/\.[jt]sx?$/.test(targetPath)) return [targetPath];
  const exts = [".ts", ".tsx", ".js", ".jsx"];
  return [targetPath, path.join(targetPath, "index")].flatMap((stem) =>
    exts.map((ext) => stem + ext),
  );
}

/**
 * Strip non-code spans (imports, comments, strings) and rank indexed symbol
 * groups by proximity to the cursor and receiver expression.
 * @param {any} entry
 * @param {string} prefix
 * @param {number} offset
 * @param {boolean} fast
 */
function rankSnapshotSymbols(entry, prefix, offset, fast) {
  const before = fast ? prefix.slice(-1400) : prefix;
  const cut = offset - before.length;
  // Never rank names found only in imports, comments or strings.
  let code = "";
  let from = Math.max(cut, entry.headerEnd);
  for (const [spanStart, spanEnd] of entry.spans) {
    if (spanStart >= offset) break;
    if (spanEnd <= cut) continue;
    if (spanStart < cut || spanEnd > offset) return null;
    if (spanStart > from) code += before.slice(from - cut, spanStart - cut) + " ";
    from = Math.max(from, spanEnd);
  }
  if (from < offset) code += before.slice(from - cut);

  /** @type {string[]} */
  const words = code.match(/[A-Za-z_$][\w$]*/g) || [];
  const receiver = code.match(/(?:^|[^\w$])([\w$]+)\s*(?:\.|::)\s*[\w$]*$/)?.[1];
  const ranked = [];

  for (const [name, { item, bindings }] of entry.groups) {
    let rank = words.lastIndexOf(name);
    for (const member of bindings) {
      rank = Math.max(rank, words.lastIndexOf(member));
    }
    if (
      bindings.has("*") &&
      item.members.some((member) =>
        words.includes(member.split("(")[0].split(" ").at(-1)),
      )
    ) {
      rank++;
    }
    if (rank < 0) continue;
    if (name === receiver || (receiver && bindings.has(receiver))) {
      rank = Infinity;
    }

    const isInstance =
      receiver &&
      (words.some((word, idx) => word === name && words[idx + 1] === receiver) ||
        words.some(
          (word, idx) =>
            word === receiver &&
            (words[idx + 1] === name || words[idx + 2] === name),
        ));
    if (isInstance && receiver !== name) rank = Number.MAX_SAFE_INTEGER;
    if (isInstance || receiver === name) {
      const prefer = (member) =>
        Number(member.startsWith("static ") === (receiver === name));
      ranked.push({
        rank,
        item: {
          ...item,
          members: [...item.members].sort((a, b) => prefer(b) - prefer(a)),
        },
      });
    } else {
      ranked.push({ rank, item });
    }
  }
  return ranked.sort((a, b) => b.rank - a.rank).map((entryItem) => entryItem.item);
}

/**
 * Resolve up to MAX_LSP_QUERIES symbol definitions with bounded concurrency.
 */
async function resolveLspDestinations(
  vscode,
  doc,
  refs,
  extRe,
  isLive,
  mapLocalDefinition,
) {
  if (!refs.length) return [];
  const slice = refs.slice(0, MAX_LSP_QUERIES);
  /** @type {(string | undefined)[]} */
  const destinations = new Array(slice.length);
  let nextIdx = 0;
  const runWorker = async () => {
    while (nextIdx < slice.length && isLive()) {
      const index = nextIdx++;
      const ref = slice[index];
      const rawDest = ref.typeProbe
        ? await typeDefinition(vscode, doc, ref.offset, extRe)
        : await definition(vscode, doc, ref.offset, extRe);
      if (!isLive()) return;
      destinations[index] = mapLocalDefinition(rawDest);
    }
  };
  const workerCount = Math.min(LSP_CONCURRENCY, slice.length);
  await Promise.all(Array.from({ length: workerCount }, runWorker));
  return destinations;
}

/**
 * Create workspace-contained, symlink-verified file reading helpers for one warmup pass.
 */
function createWarmupWorkspace({
  vscode,
  workspace,
  folder,
  root,
  realRoot,
  realFile,
  file,
  options,
  excluded,
  isValidDoc,
  isLive,
  deps,
}) {
  let remainingBytes = 2 * 1024 * 1024;

  // Translate a canonical path back into the workspace's logical namespace.
  // This catches links into ignored directories or a nested workspace folder.
  function mapCanonicalPath(real, languageId) {
    if (!allowed(realRoot, real)) return;
    const mapped = path.join(root, path.relative(realRoot, real));
    if (
      workspace.getWorkspaceFolder(vscode.Uri.file(mapped))?.uri.toString() !==
      folder.uri.toString()
    ) {
      return;
    }
    if (
      excluded(
        { languageId, uri: vscode.Uri.file(real), fileName: real },
        options(),
      )
    ) {
      return;
    }
    return mapped;
  }

  function mapLocalDefinition(dest) {
    if (!dest) return;
    if (allowed(root, dest)) return dest;
    if (allowed(realRoot, dest)) {
      return path.join(root, path.relative(realRoot, dest));
    }
  }

  async function readSafeFile(target) {
    if (!isLive() || !allowed(root, target)) return;
    const uri = vscode.Uri.file(target);
    if (
      workspace.getWorkspaceFolder(uri)?.uri.toString() !==
      folder.uri.toString()
    ) {
      return;
    }
    const languageId = LANGUAGES[path.extname(target).slice(1)];
    if (
      !languageId ||
      excluded({ languageId, uri, fileName: target }, options())
    ) {
      return;
    }
    const realTarget = await fs.realpath(target);
    if (
      !isLive() ||
      samePath(realFile, realTarget) ||
      path.extname(realTarget) !== path.extname(target)
    ) {
      return;
    }
    const mapped = mapCanonicalPath(realTarget, languageId);
    if (!mapped) return;
    deps.add(mapped);
    deps.add(realTarget);
    const stat = await fs.lstat(realTarget);
    if (!stat.isFile() || stat.size > MAX_SOURCE || !isLive()) return;
    const openDoc = workspace.textDocuments.find(
      (doc) =>
        doc.uri.scheme === "file" &&
        !doc.uri.authority &&
        [target, mapped, realTarget].some((candidate) =>
          samePath(doc.uri.fsPath, candidate),
        ),
    );
    if (openDoc) {
      if (!isValidDoc(openDoc) || openDoc.languageId !== languageId) return;
      if (openDoc.lineCount > 16000) return;
      const length = openDoc.offsetAt(
        openDoc.lineAt(openDoc.lineCount - 1).range.end,
      );
      if (length > MAX_SOURCE || length > remainingBytes) return;
      remainingBytes -= length;
      return openDoc.getText();
    }
    if (stat.size > remainingBytes) return;
    remainingBytes -= stat.size;
    const handle = await fs.open(realTarget, "r");
    try {
      const check = await handle.stat();
      if (
        !isLive() ||
        check.dev !== stat.dev ||
        check.ino !== stat.ino ||
        check.size !== stat.size ||
        !samePath(await fs.realpath(target), realTarget) ||
        !samePath(await fs.realpath(root), realRoot) ||
        !samePath(await fs.realpath(file), realFile) ||
        !isLive()
      ) {
        return;
      }
      const buf = Buffer.alloc(check.size + 1);
      const { bytesRead } = await handle.read(buf);
      if (bytesRead === check.size) return buf.toString("utf8", 0, bytesRead);
    } finally {
      await handle.close();
    }
  }

  return { mapCanonicalPath, mapLocalDefinition, readSafeFile };
}

function index(vscode, conn, options, excluded) {
  const { workspace, window } = vscode;

  const indexState = {
    generation: 0,
    /** @type {any} */
    entry: undefined,
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    timer: undefined,
    /** @type {any} */
    watcher: undefined,
    disposed: false,
    /** @type {any[]} */
    listeners: [],
    // Serialize reads across canceled generations. Source text lives only in warm().
    pending: Promise.resolve(),
  };

  const activeDoc = () => window.activeTextEditor?.document;

  const isEnabled = () =>
    !indexState.disposed &&
    workspace.isTrusted &&
    !conn.paused &&
    conn.profile &&
    isFim(conn.profile) &&
    options(activeDoc()).symbolContext;

  const isValidDoc = (doc) =>
    doc &&
    !doc.isClosed &&
    doc.uri.scheme === "file" &&
    !doc.uri.authority &&
    Object.values(LANGUAGES).includes(doc.languageId) &&
    !excluded(doc, options());

  function schedule(clear = true) {
    clearTimeout(indexState.timer);
    const id = ++indexState.generation;
    if (clear) indexState.entry = undefined;
    if (!isEnabled() || !isValidDoc(activeDoc())) {
      indexState.entry = undefined;
      return;
    }
    indexState.timer = setTimeout(() => {
      indexState.pending = indexState.pending
        .then(() => warm(id))
        .catch(() => {});
    }, 90);
  }

  async function warm(id) {
    const doc = activeDoc();
    const profile = conn.profile;
    const version = doc?.version;
    const isLive = () =>
      indexState.generation === id &&
      doc === activeDoc() &&
      doc?.version === version &&
      profile === conn.profile &&
      isEnabled() &&
      isValidDoc(doc);

    if (!isLive() || doc.lineCount > 16000) return;
    const folder = workspace.getWorkspaceFolder(doc.uri);
    if (!folder || folder.uri.scheme !== "file" || folder.uri.authority) return;
    const root = folder.uri.fsPath;
    const file = doc.uri.fsPath;
    if (
      !allowed(root, file) ||
      doc.offsetAt(doc.lineAt(doc.lineCount - 1).range.end) > MAX_SOURCE
    ) {
      return;
    }

    const lspLang = isLspLanguage(doc.languageId);
    const java = doc.languageId === "java";
    const source = doc.getText();
    const data = lspLang
      ? scanDocument(source, doc.languageId)
      : scan(source, java);
    const info = lspLang
      ? data && { pkg: data.pkg, refs: data.refs }
      : data && imports(data.tokens, java, false, data.offsets);
    if (!info || info.refs.length > MAX_REFS) {
      indexState.entry = undefined;
      return;
    }

    const plan = JSON.stringify(info);
    if (
      indexState.entry?.doc === doc &&
      indexState.entry.plan === plan &&
      indexState.entry.profile === profile
    ) {
      indexState.entry.version = version;
      indexState.entry.spans = data.spans;
      indexState.entry.headerEnd = data.headerEnd;
      indexState.entry.length = source.length;
      return;
    }

    indexState.entry = undefined;
    const realRoot = await fs.realpath(root);
    if (!isLive()) return;
    const realFile = await fs.realpath(file);
    if (!isLive()) return;

    const deps = new Set();
    const groups = new Map();
    const conflicts = new Set();
    const fileCache = new Map();

    const fsGuard = createWarmupWorkspace({
      vscode,
      workspace,
      folder,
      root,
      realRoot,
      realFile,
      file,
      options,
      excluded,
      isValidDoc,
      isLive,
      deps,
    });
    if (!fsGuard.mapCanonicalPath(realFile, doc.languageId)) return;

    const loading = { doc, profile, deps };
    indexState.entry = loading;

    const origins = new Map();
    const docSymCache = new Map();
    const extRe = extensionRegex(doc.languageId);
    const budget = { queries: 0, docSymQueries: 0 };

    const lspDestinations = lspLang
      ? await resolveLspDestinations(
          vscode,
          doc,
          info.refs,
          extRe,
          isLive,
          fsGuard.mapLocalDefinition,
        )
      : [];
    if (!isLive()) return;

    const loadCachedFile = async (target) => {
      if (fileCache.size >= MAX_FILES && !fileCache.has(target)) {
        indexState.entry = undefined;
        return { overflow: true, src: undefined };
      }
      if (!fileCache.has(target)) {
        fileCache.set(
          target,
          await fsGuard.readSafeFile(target).catch(() => undefined),
        );
      }
      return { overflow: false, src: fileCache.get(target) };
    };

    for (let refIdx = 0; refIdx < info.refs.length; refIdx++) {
      const ref = info.refs[refIdx];
      if (!isLive()) return;

      if (lspLang) {
        /** @type {string[]} */
        const paths = [];
        const dest =
          refIdx < lspDestinations.length ? lspDestinations[refIdx] : undefined;
        if (dest) paths.push(dest);
        if (!paths.length && !ref.typeProbe) {
          const fallback = await localCandidates(
            file,
            root,
            doc.languageId,
            ref,
          );
          if (!isLive()) return;
          for (const candidate of fallback) {
            if (!paths.includes(candidate)) paths.push(candidate);
          }
        }
        let matchedFiles = 0;
        for (const target of paths) {
          if (!isLive()) return;
          if (target === file || !allowed(root, target)) continue;
          deps.add(target);
          const { overflow, src } = await loadCachedFile(target);
          if (overflow) return;
          if (!src || !isLive()) continue;
          if (
            !docSymCache.has(target) &&
            budget.docSymQueries < MAX_DOC_SYMBOLS
          ) {
            budget.docSymQueries++;
            docSymCache.set(
              target,
              await documentSymbols(vscode, vscode.Uri.file(target)),
            );
            if (!isLive()) return;
          }
          let item;
          try {
            item = extractDeclarations(src, doc.languageId, ref, {
              samePackage: Boolean(
                ref.samePkg &&
                  samePath(path.dirname(target), path.dirname(file)),
              ),
              expectedPkg: info.pkg,
              docSymbols: docSymCache.get(target),
              targetPath: target,
            });
          } catch {
            item = undefined;
          }
          if (!item) continue;
          const groupKey = item.name;
          const existing = groups.get(groupKey);
          if (existing) {
            for (const member of item.members || []) {
              if (!existing.item.members.includes(member)) {
                existing.item.members.push(member);
              }
            }
            if (ref.typeProbe) existing.bindings.add(ref.name);
            if (ref.member) existing.bindings.add(ref.member);
          } else {
            const bindings = new Set();
            if (ref.typeProbe) bindings.add(ref.name);
            if (ref.member) bindings.add(ref.member);
            groups.set(groupKey, {
              target,
              item: { ...item, members: [...(item.members || [])] },
              exported: ref.exported,
              bindings,
            });
          }
          matchedFiles++;
          const allowMultiFile =
            doc.languageId === "go" && (ref.namespace || ref.samePkg);
          if (!allowMultiFile || matchedFiles >= 4) break;
        }
        continue;
      }

      if (!ref.implicit) {
        const origin = ref.path
          ? JSON.stringify([ref.path, ref.exported])
          : ref.pkg;
        if (origins.has(ref.name) && origins.get(ref.name) !== origin) {
          conflicts.add(ref.name);
        }
        origins.set(ref.name, origin);
      }
      const isAlias = ref.path && /^[@~]\//.test(ref.path);
      const paths = isAlias ? [] : candidates(file, info, ref);
      // Resolve aliases through the language service. Apply the same checks to
      // the returned location as for static candidates, including on fallback.
      if (isAlias && budget.queries++ < 4) {
        const dest = fsGuard.mapLocalDefinition(
          await definition(vscode, doc, ref.offset),
        );
        if (!isLive()) return;
        if (dest) paths.push(dest);
      }
      for (const target of paths) {
        if (!isLive()) return;
        if (target === file || !allowed(root, target)) continue;
        deps.add(target);
        const { overflow, src } = await loadCachedFile(target);
        if (overflow) return;
        if (!src || !isLive()) continue;
        let item;
        try {
          item = declarations(src, ref, info.pkg === ref.pkg);
        } catch {
          item = undefined;
        }
        if (!item) {
          if (
            ref.path &&
            !isAlias &&
            budget.queries < 4 &&
            /\bexport\s*(?:\*|\{)/.test(src)
          ) {
            budget.queries++;
            const dest = fsGuard.mapLocalDefinition(
              await definition(vscode, doc, ref.offset),
            );
            if (!isLive()) return;
            if (dest && !paths.includes(dest)) {
              paths.splice(paths.indexOf(target) + 1, paths.length, dest);
              continue;
            }
          }
          if (ref.path) break;
          continue;
        }
        const existing = groups.get(ref.name);
        if (
          existing &&
          (existing.target !== target || existing.exported !== ref.exported)
        ) {
          conflicts.add(ref.name);
        } else if (existing) {
          existing.item.members.push(...item.members);
          if (ref.member) existing.bindings.add(ref.member);
        } else {
          groups.set(ref.name, {
            target,
            item,
            exported: ref.exported,
            bindings: new Set(ref.member ? [ref.member] : []),
          });
        }
        if (ref.path) break;
      }
    }

    for (const conflictKey of conflicts) groups.delete(conflictKey);
    if (
      isLive() &&
      samePath(await fs.realpath(root), realRoot) &&
      samePath(await fs.realpath(file), realFile) &&
      isLive()
    ) {
      indexState.entry = {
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
  }

  function snapshot(doc, prefix, offset, fast, symbolBudget) {
    const entry = indexState.entry;
    if (
      !entry?.groups ||
      entry.doc !== doc ||
      entry.version !== doc.version ||
      entry.profile !== conn.profile ||
      !isEnabled() ||
      activeDoc() !== doc ||
      !isValidDoc(doc)
    ) {
      return;
    }
    const symbols = rankSnapshotSymbols(entry, prefix, offset, fast);
    if (!symbols) return;
    const version = doc.version;
    const hint = render(symbols, fast, symbolBudget, doc.languageId);
    if (!hint) return;
    return {
      symbols,
      key: JSON.stringify([entry.id, hint]),
      current: () =>
        indexState.entry === entry &&
        isEnabled() &&
        entry.profile === conn.profile &&
        activeDoc() === doc &&
        isValidDoc(doc) &&
        doc.version === version,
    };
  }

  // Simple member typing changes neither imports nor lexical boundaries.
  // Rebuild asynchronously for edits that can introduce new type names.
  function handleEdit({ document, contentChanges }) {
    if (document !== activeDoc()) return handleFileChange(document.uri);
    const change = contentChanges?.length === 1 && contentChanges[0];
    const entry = indexState.entry;
    if (
      entry?.groups &&
      entry.doc === document &&
      document.version === entry.version + 1 &&
      change &&
      change.rangeLength === 0 &&
      change.rangeOffset > entry.headerEnd &&
      entry.length + change.text.length <= MAX_SOURCE &&
      /^[a-z0-9_.$]+$/.test(change.text) &&
      !entry.spans.some(([, spanEnd]) => spanEnd >= change.rangeOffset)
    ) {
      entry.length += change.text.length;
      entry.version = document.version;
      return;
    }
    schedule(!entry?.groups);
  }

  function handleFileChange(uri) {
    if (
      uri &&
      (indexState.entry?.deps.has(uri.fsPath) ||
        activeDoc()?.uri.fsPath === uri.fsPath)
    ) {
      schedule();
    }
  }

  function reset() {
    indexState.watcher?.dispose();
    indexState.watcher = undefined;
    for (const listener of indexState.listeners.splice(0)) listener.dispose();
    schedule();
    if (!isEnabled()) return;
    indexState.listeners.push(
      workspace.onDidChangeTextDocument(handleEdit),
      workspace.onDidOpenTextDocument((doc) => handleFileChange(doc.uri)),
      workspace.onDidSaveTextDocument((doc) => handleFileChange(doc.uri)),
      workspace.onDidCloseTextDocument((doc) => handleFileChange(doc.uri)),
    );
    if (workspace.onDidRenameFiles) {
      indexState.listeners.push(
        workspace.onDidRenameFiles((event) => {
          for (const renamed of event.files) {
            handleFileChange(renamed.oldUri);
            handleFileChange(renamed.newUri);
          }
        }),
      );
    }
    indexState.watcher = workspace.createFileSystemWatcher(
      "**/*.{java,ts,tsx,js,jsx,py,go,rs}",
    );
    indexState.watcher.onDidCreate(handleFileChange);
    indexState.watcher.onDidDelete(handleFileChange);
    indexState.watcher.onDidChange(handleFileChange);
  }

  const trustListener = workspace.onDidGrantWorkspaceTrust?.(reset);
  const foldersListener = workspace.onDidChangeWorkspaceFolders?.(reset);
  const editorListener = window.onDidChangeActiveTextEditor?.(reset);

  return {
    reset,
    snapshot,
    dispose() {
      indexState.disposed = true;
      trustListener?.dispose();
      foldersListener?.dispose();
      editorListener?.dispose();
      reset();
    },
  };
}

module.exports = { index, candidates, allowed };
