// @ts-check
"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const { allowed } = require("./symbolPaths");
const {
  MAX_REFS,
  MAX_MEMBERS,
  IDENT,
  scanSpans,
  blankSpans,
  bodyWords,
  extractBraceBody,
  splitTopLevel,
  lineStarts,
  collectHeader,
} = require("./lspCommon");

const GO_STDLIB = new Set([
  "archive", "bufio", "bytes", "cmp", "compress", "container", "context",
  "crypto", "database", "debug", "embed", "encoding", "errors", "expvar",
  "flag", "fmt", "go", "hash", "html", "image", "index", "io", "iter", "log",
  "maps", "math", "mime", "net", "os", "path", "plugin", "reflect", "regexp",
  "runtime", "slices", "sort", "strconv", "strings", "sync", "syscall",
  "testing", "text", "time", "unicode", "unique", "unsafe",
]);

const GO_KEYWORDS = new Set([
  "break", "case", "chan", "const", "continue", "default", "defer", "else",
  "fallthrough", "for", "func", "go", "goto", "if", "import", "interface",
  "map", "package", "range", "return", "select", "struct", "switch", "type",
  "var", "nil", "true", "false", "iota", "error", "string", "bool", "byte",
  "rune", "any", "int", "int8", "int16", "int32", "int64", "uint", "uint8",
  "uint16", "uint32", "uint64", "uintptr", "float32", "float64", "complex64",
  "complex128", "make", "new", "len", "cap", "append", "copy", "close",
  "delete", "panic", "recover", "print", "println", "min", "max", "clear",
]);

const GO_SAFE = /^[A-Za-z0-9_.*\[\](),\s<>|~-]+$/;

/**
 * Scan Go package, imports, qualified usages, and same-package identifiers.
 * @param {string} source
 * @param {string} masked
 * @param {[number, number][]} spans
 */
function scanGo(source, masked, spans) {
  const pkgMatch = masked.match(/^[ \t]*package[ \t]+([A-Za-z_]\w*)/m);
  const pkg = pkgMatch ? pkgMatch[1] : "";
  let headerEnd = pkgMatch ? pkgMatch.index + pkgMatch[0].length : 0;

  /** @type {Map<string, string>} */
  const pkgImports = new Map();
  let relevant = false;

  const parseImportLine = (line) => {
    const m = line.match(/^\s*(?:([A-Za-z_]\w*|\.|_)\s+)?"([^"\r\n]+)"/);
    if (!m) return;
    const alias = m[1];
    const importPath = m[2];
    if (alias === "_" || alias === ".") return;
    const first = importPath.split("/")[0];
    if (!GO_STDLIB.has(first)) relevant = true;
    const segs = importPath.split("/").filter(Boolean);
    const base = segs.at(-1)?.replace(/^v\d+$/, "") || segs.at(-2) || "";
    const local = alias || base;
    if (IDENT.test(local)) pkgImports.set(local, importPath);
  };

  const importBlockRe =
    /^[ \t]*import[ \t]*(?:\(([\s\S]*?)\)|(?:[A-Za-z_]\w*|\.|_)?[ \t]*"[^"\r\n]+")/gm;
  let m;
  while ((m = importBlockRe.exec(source))) {
    const kwOffset = m.index + m[0].indexOf("import");
    if (spans.some(([a, b]) => kwOffset >= a && kwOffset < b)) continue;
    const stmtEnd = m.index + m[0].length;
    if (stmtEnd > headerEnd) headerEnd = stmtEnd;
    if (m[1] != null) {
      for (const line of m[1].split(/\r?\n/)) parseImportLine(line);
    } else {
      parseImportLine(m[0].replace(/^\s*import\s+/, ""));
    }
  }

  /** @type {import("./lspCommon").LspRef[]} */
  const refs = [];
  /** @type {Set<string>} */
  const seenKey = new Set();

  const qualRe = /\b([A-Za-z_]\w*)\s*\.\s*([A-Za-z_]\w*)?/g;
  qualRe.lastIndex = headerEnd;
  while ((m = qualRe.exec(masked))) {
    const left = m[1];
    const right = m[2] || "";
    const mod = pkgImports.get(left);
    if (!mod) continue;
    const first = mod.split("/")[0];
    if (GO_STDLIB.has(first)) continue;
    if (right) {
      const k = left + "." + right;
      if (!seenKey.has(k)) {
        seenKey.add(k);
        refs.push({
          name: right,
          exported: right,
          module: mod,
          member: right,
          offset: m.index + m[0].lastIndexOf(right),
        });
      }
      const nsKey = left + ".*";
      if (!seenKey.has(nsKey)) {
        seenKey.add(nsKey);
        refs.push({
          name: left,
          exported: "*",
          module: mod,
          namespace: true,
          offset: m.index + m[0].lastIndexOf(right),
        });
      }
    } else {
      const nsKey = left + ".*";
      if (!seenKey.has(nsKey)) {
        seenKey.add(nsKey);
        refs.push({
          name: left,
          exported: "*",
          module: mod,
          namespace: true,
          offset: m.index,
        });
      }
    }
  }

  const localDeclared = new Set();
  const declRe =
    /^[ \t]*(?:func[ \t]+(?:\([^)]*\)[ \t]*)?|type[ \t]+)([A-Za-z_]\w*)/gm;
  while ((m = declRe.exec(masked))) localDeclared.add(m[1]);

  const { firstOffset } = bodyWords(masked, headerEnd);
  for (const [word, offset] of firstOffset) {
    if (refs.length >= MAX_REFS) break;
    if (
      GO_KEYWORDS.has(word) ||
      pkgImports.has(word) ||
      localDeclared.has(word) ||
      word.length < 2
    )
      continue;
    const prev = masked.slice(Math.max(0, offset - 3), offset).trimEnd();
    if (prev.endsWith(".")) continue;
    const after = masked.slice(offset + word.length, offset + word.length + 4);
    const isUsedSymbol = /^[A-Z]/.test(word) || /^\s*[.(]/.test(after);
    if (!isUsedSymbol) continue;
    if (!seenKey.has("same:" + word)) {
      seenKey.add("same:" + word);
      refs.push({
        name: word,
        exported: word,
        samePkg: true,
        offset,
        implicit: true,
      });
    }
  }

  const recvRe = /\b([A-Za-z_]\w*)\s*\./g;
  recvRe.lastIndex = headerEnd;
  /** @type {Map<string, number>} */
  const receivers = new Map();
  while ((m = recvRe.exec(masked))) {
    const name = m[1];
    if (!pkgImports.has(name) && !GO_KEYWORDS.has(name)) {
      receivers.set(name, m.index);
    }
  }
  let probes = 0;
  for (const [name, offset] of [...receivers.entries()].reverse()) {
    if (probes >= 2 || refs.length >= MAX_REFS) break;
    refs.push({ name, exported: "*", samePkg: true, offset, typeProbe: true });
    probes++;
  }

  return {
    spans,
    headerEnd,
    pkg,
    refs: refs.slice(0, MAX_REFS),
    relevant,
  };
}

/**
 * Deterministic Go local package file candidates as fallback when LSP is unavailable.
 * @param {string} file
 * @param {string} root
 * @param {import("./lspCommon").LspRef} ref
 * @returns {Promise<string[]>}
 */
async function goCandidates(file, root, ref) {
  const dir = path.dirname(file);
  const isTestFile = /_test\.go$/.test(file);
  const listGoDir = async (targetDir, limit) => {
    if (!allowed(root, path.join(targetDir, "_.go"))) return [];
    try {
      const entries = await fs.readdir(targetDir, { withFileTypes: true });
      return entries
        .filter(
          (e) =>
            e.isFile() &&
            e.name.endsWith(".go") &&
            (isTestFile || !e.name.endsWith("_test.go")),
        )
        .map((e) => path.join(targetDir, e.name))
        .filter((p) => p !== file && allowed(root, p))
        .sort()
        .slice(0, limit);
    } catch {
      return [];
    }
  };
  if (ref.samePkg) return listGoDir(dir, 16);
  const mod = ref.module || "";
  const parts = mod.split("/").filter(Boolean);
  if (!parts.length || GO_STDLIB.has(parts[0])) return [];
  for (let i = 0; i < parts.length; i++) {
    const candidateDir = path.join(root, ...parts.slice(i));
    const files = await listGoDir(candidateDir, 12);
    if (files.length) return files;
  }
  return [];
}

/**
 * Sanitize a Go function/method signature header after `func` / receiver.
 * @param {string} sigText
 */
function formatGoSig(sigText) {
  const s = sigText.replace(/\s+/g, " ").trim();
  if (!s || s.length > 220 || !GO_SAFE.test(s)) return undefined;
  if (!/^[A-Za-z_]\w*(?:\[[^\]]+\])?\s*\(/.test(s)) return undefined;
  return s;
}

/**
 * Extract Go visible declarations (func, struct + receiver methods, interface, or package exports).
 * @param {string} source
 * @param {import("./lspCommon").LspRef} ref
 * @param {boolean} samePackage
 * @param {string} expectedPkg
 * @param {import("./symbolPaths").SafeDocumentSymbol[] | undefined} docSymbols
 */
function extractGo(source, ref, samePackage, expectedPkg, docSymbols) {
  const spans = scanSpans(source, "go");
  if (!spans) return undefined;
  const masked = blankSpans(source, spans);
  const pkgMatch = masked.match(/^[ \t]*package[ \t]+([A-Za-z_]\w*)/m);
  if (!pkgMatch) return undefined;
  if (samePackage && expectedPkg && pkgMatch[1] !== expectedPkg)
    return undefined;

  const lines = masked.split(/\r?\n/);
  const visible = (name) => samePackage || /^[A-Z]/.test(name);

  const collectReceiverMethods = (typeName) => {
    /** @type {string[]} */
    const methods = [];
    const hintLines = new Set(
      (docSymbols || [])
        .filter((s) => s.owner === typeName && visible(s.name))
        .map((s) => s.startLine),
    );
    const checkLine = (i) => {
      const t = (lines[i] || "").trim();
      if (!t.startsWith("func ")) return i;
      const collected = collectHeader(lines, i, "{", 6);
      if (!collected) return i;
      const m = collected.header.match(
        /^func\s*\(\s*(?:[A-Za-z_]\w*\s+)?\*?\s*([A-Za-z_]\w*)(?:\[[^\]]+\])?\s*\)\s*([A-Za-z_]\w*[\s\S]*)$/,
      );
      if (m && m[1] === typeName) {
        const methodName = m[2].match(/^([A-Za-z_]\w*)/)?.[1];
        if (methodName && visible(methodName)) {
          const sig = formatGoSig(m[2]);
          if (sig) methods.push(sig);
        }
      }
      return collected.endLine;
    };
    if (hintLines.size) {
      for (const idx of hintLines) checkLine(idx);
    }
    if (!methods.length) {
      for (let i = 0; i < lines.length && methods.length < MAX_MEMBERS; i++) {
        if (/^func\s*\(/.test(lines[i])) i = checkLine(i);
      }
    }
    return methods;
  };

  const starts = lineStarts(masked);
  const collectBlockMembers = (startLine, isStruct) => {
    /** @type {string[]} */
    const members = [];
    const block = extractBraceBody(masked, starts[startLine] || 0);
    if (!block) return members;
    for (const seg of splitTopLevel(block.body, "\n;")) {
      if (members.length >= MAX_MEMBERS) break;
      const t = seg.trim();
      if (!t) continue;
      if (isStruct) {
        const fm = t.match(/^([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s+(.+)$/);
        if (fm) {
          const names = fm[1].split(",").map((x) => x.trim());
          const ftype = fm[2].replace(/\s+/g, " ").trim();
          if (
            names.every((n) => visible(n)) &&
            GO_SAFE.test(ftype) &&
            ftype.length <= 80
          ) {
            members.push(names.join(", ") + " " + ftype);
          }
        }
      } else {
        const nm = t.match(/^([A-Za-z_]\w*)/)?.[1];
        if (nm && visible(nm)) {
          const sig = formatGoSig(t);
          if (sig) members.push(sig);
        }
      }
    }
    return members;
  };

  const extractNamedType = (typeName, outName) => {
    if (!visible(typeName)) return undefined;
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(
        new RegExp(
          `^type\\s+${typeName}(?:\\[[^\\]]+\\])?\\s+(struct|interface)\\s*\\{`,
        ),
      );
      if (!m) continue;
      const isStruct = m[1] === "struct";
      const members = [
        ...collectReceiverMethods(typeName),
        ...collectBlockMembers(i, isStruct),
      ].slice(0, MAX_MEMBERS);
      if (members.length) {
        return { name: outName || typeName, kind: "type", comment: "//", members };
      }
    }
    const methods = collectReceiverMethods(typeName);
    if (methods.length) {
      return { name: outName || typeName, kind: "type", comment: "//", members: methods };
    }
    return undefined;
  };

  if (ref.exported === "*") {
    if (ref.typeProbe) {
      const sym = docSymbols?.find(
        (s) =>
          !s.owner &&
          visible(s.name) &&
          /^type\s+/.test((lines[s.startLine] || "").trim()),
      );
      if (sym) {
        const res = extractNamedType(sym.name, sym.name);
        if (res) return res;
      }
      for (let i = 0; i < lines.length; i++) {
        const m = lines[i].match(
          /^type\s+([A-Za-z_]\w*)(?:\[[^\]]+\])?\s+(?:struct|interface)\s*\{/,
        );
        if (m && visible(m[1])) {
          const res = extractNamedType(m[1], m[1]);
          if (res) return res;
        }
      }
      return undefined;
    }
    /** @type {string[]} */
    const members = [];
    for (let i = 0; i < lines.length && members.length < MAX_MEMBERS; i++) {
      if (/^func\s+[A-Za-z_]/.test(lines[i])) {
        const collected = collectHeader(lines, i, "{", 6);
        if (!collected) continue;
        const m = collected.header.match(/^func\s+([A-Za-z_]\w*[\s\S]*)$/);
        const fnName = m?.[1].match(/^([A-Za-z_]\w*)/)?.[1];
        if (m && fnName && visible(fnName)) {
          const sig = formatGoSig(m[1]);
          if (sig) members.push(sig);
        }
        i = collected.endLine;
      } else {
        const tm = lines[i].match(/^type\s+([A-Za-z_]\w*)\s+(struct|interface)\b/);
        if (tm && visible(tm[1])) members.push("type " + tm[1] + " " + tm[2]);
      }
    }
    if (members.length) {
      return { name: ref.name, kind: "package", comment: "//", members };
    }
    return undefined;
  }

  const targetName = ref.exported;
  if (!visible(targetName)) return undefined;

  for (let i = 0; i < lines.length; i++) {
    if (new RegExp(`^func\\s+${targetName}(?:\\[|\\()`).test(lines[i])) {
      const collected = collectHeader(lines, i, "{", 6);
      const rest = collected?.header.replace(/^func\s+/, "");
      const sig = rest && formatGoSig(rest);
      if (sig) {
        return { name: ref.name, kind: "func", comment: "//", fn: sig, members: [] };
      }
    }
  }

  return extractNamedType(targetName, ref.name);
}

module.exports = { scanGo, goCandidates, extractGo };
