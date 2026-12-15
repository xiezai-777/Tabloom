// @ts-check
"use strict";
const path = require("node:path");
const { allowed } = require("./symbolPaths");
const {
  MAX_REFS,
  MAX_MEMBERS,
  scanSpans,
  blankSpans,
  bodyWords,
  stripParamDefaults,
  collectHeader,
} = require("./lspCommon");

const PY_STDLIB = new Set([
  "abc", "argparse", "asyncio", "base64", "bisect", "collections", "concurrent",
  "contextlib", "copy", "csv", "dataclasses", "datetime", "decimal", "enum",
  "functools", "glob", "gzip", "hashlib", "heapq", "hmac", "html", "http",
  "importlib", "inspect", "io", "itertools", "json", "logging", "math",
  "multiprocessing", "operator", "os", "pathlib", "pickle", "platform",
  "pprint", "queue", "random", "re", "secrets", "shutil", "signal", "socket",
  "sqlite3", "ssl", "statistics", "string", "struct", "subprocess", "sys",
  "tempfile", "textwrap", "threading", "time", "timeit", "traceback", "types",
  "typing", "unittest", "urllib", "uuid", "warnings", "weakref", "xml",
  "zipfile", "zlib", "__future__",
]);

const PY_SAFE = /^[*A-Za-z0-9_.\[\],:| &?/-]+$/;

/**
 * Scan Python imports and used refs with exact identifier offsets.
 * @param {string} _source
 * @param {string} masked
 * @param {[number, number][]} spans
 */
function scanPython(_source, masked, spans) {
  /** @type {import("./lspCommon").LspRef[]} */
  const rawRefs = [];
  let headerEnd = 0;
  let relevant = false;

  const fromRe =
    /^[ \t]*from[ \t]+(\.*[A-Za-z_][\w.]*|\.+)[ \t]+import[ \t]+(\([\s\S]*?\)|[^\r\n]+)/gm;
  let m;
  while ((m = fromRe.exec(masked))) {
    const mod = m[1];
    const body = m[2];
    const stmtEnd = m.index + m[0].length;
    if (stmtEnd > headerEnd) headerEnd = stmtEnd;
    const bodyStart = m.index + m[0].indexOf(body);
    const rootPkg = mod.replace(/^\.+/, "").split(".")[0];
    if (mod.startsWith(".") || (rootPkg && !PY_STDLIB.has(rootPkg)))
      relevant = true;
    const itemRe = /([A-Za-z_]\w*)(?:\s+as\s+([A-Za-z_]\w*))?/g;
    let im;
    while ((im = itemRe.exec(body))) {
      const exported = im[1];
      const local = im[2] || exported;
      if (exported === "as") continue;
      rawRefs.push({
        name: local,
        exported,
        module: mod,
        offset: bodyStart + im.index,
      });
    }
  }

  const impRe = /^[ \t]*import[ \t]+([^\r\n]+)/gm;
  while ((m = impRe.exec(masked))) {
    const list = m[1];
    const stmtEnd = m.index + m[0].length;
    if (stmtEnd > headerEnd) headerEnd = stmtEnd;
    const listStart = m.index + m[0].indexOf(list);
    const partRe = /([A-Za-z_][\w.]*)(?:\s+as\s+([A-Za-z_]\w*))?/g;
    let pm;
    while ((pm = partRe.exec(list))) {
      const mod = pm[1];
      const parts = mod.split(".");
      if (!PY_STDLIB.has(parts[0])) relevant = true;
      const local = pm[2] || parts[0];
      const targetOffset =
        listStart + pm.index + mod.length - parts[parts.length - 1].length;
      rawRefs.push({
        name: local,
        exported: "*",
        module: mod,
        namespace: true,
        offset: targetOffset,
      });
    }
  }

  const { used } = bodyWords(masked, headerEnd);
  const refs = rawRefs.filter((r) => used.has(r.name));

  const known = new Set(refs.map((r) => r.name));
  const recvRe = /(?:^|[^\w])([A-Za-z_]\w*)\s*\./g;
  recvRe.lastIndex = headerEnd;
  /** @type {Map<string, number>} */
  const receivers = new Map();
  while ((m = recvRe.exec(masked))) {
    const name = m[1];
    if (
      !known.has(name) &&
      name !== "self" &&
      name !== "cls" &&
      name !== "super"
    ) {
      receivers.set(name, m.index + m[0].indexOf(name));
    }
  }
  let probes = 0;
  for (const [name, offset] of [...receivers.entries()].reverse()) {
    if (probes >= 2 || refs.length >= MAX_REFS) break;
    refs.push({ name, exported: "*", offset, typeProbe: true });
    probes++;
  }

  return {
    spans,
    headerEnd,
    pkg: "",
    refs: refs.slice(0, MAX_REFS),
    relevant,
  };
}

/**
 * Deterministic Python local module candidates as fallback when LSP is unavailable.
 * @param {string} file
 * @param {string} root
 * @param {import("./lspCommon").LspRef} ref
 */
function pythonCandidates(file, root, ref) {
  const mod = ref.module || "";
  if (!mod) return [];
  const dir = path.dirname(file);
  /** @type {string[]} */
  const out = [];
  const pushMod = (baseDir, segments) => {
    const target = path.join(baseDir, ...segments);
    if (segments.length) {
      out.push(target + ".py", path.join(target, "__init__.py"));
    }
    if (ref.exported && ref.exported !== "*") {
      const sub = path.join(target, ref.exported);
      out.push(sub + ".py", path.join(sub, "__init__.py"));
    }
  };
  const dotMatch = mod.match(/^(\.+)(.*)$/);
  if (dotMatch) {
    let base = dir;
    for (let i = 1; i < dotMatch[1].length; i++) base = path.dirname(base);
    const segs = dotMatch[2] ? dotMatch[2].split(".").filter(Boolean) : [];
    pushMod(base, segs);
    return out.filter((p) => allowed(root, p));
  }
  const segs = mod.split(".").filter(Boolean);
  if (!segs.length || PY_STDLIB.has(segs[0])) return [];
  pushMod(root, segs);
  pushMod(path.join(root, "src"), segs);
  return out.filter((p) => allowed(root, p));
}

/**
 * Sanitize a Python `def ...` header into `name(params) -> ret`.
 * @param {string} header
 * @param {string} [alias]
 */
function formatPyDef(header, alias) {
  const m = header.match(
    /^(?:(async)\s+)?def\s+([A-Za-z_]\w*)\s*\(([\s\S]*)\)\s*(?:->\s*([\s\S]+))?$/,
  );
  if (!m) return undefined;
  const isAsync = Boolean(m[1]);
  const name = alias || m[2];
  const params = stripParamDefaults(m[3], PY_SAFE);
  if (params == null) return undefined;
  const ret = m[4]?.replace(/\s+/g, " ").trim();
  if (ret && (!PY_SAFE.test(ret) || ret.length > 60)) return undefined;
  const sig =
    (isAsync ? "async " : "") +
    name +
    "(" +
    params +
    ")" +
    (ret ? " -> " + ret : "");
  return sig.length <= 240 ? sig : undefined;
}

/**
 * Sanitize a Python typed class field like `limit: int = 10` -> `limit: int`.
 * @param {string} line
 */
function formatPyField(line) {
  const m = line.trim().match(/^([A-Za-z_]\w*)\s*:\s*([^=]+?)(?:\s*=.*)?$/);
  if (!m) return undefined;
  const name = m[1];
  if (name.startsWith("_")) return undefined;
  const type = m[2].replace(/\s+/g, " ").trim();
  if (!type || !PY_SAFE.test(type) || type.length > 60) return undefined;
  return name + ": " + type;
}

/**
 * Extract Python visible declarations from verified local source.
 * @param {string} source
 * @param {import("./lspCommon").LspRef} ref
 * @param {import("./symbolPaths").SafeDocumentSymbol[] | undefined} docSymbols
 * @param {string} [targetPath]
 */
function extractPython(source, ref, docSymbols, targetPath) {
  const spans = scanSpans(source, "python");
  if (!spans) return undefined;
  const masked = blankSpans(source, spans);
  const lines = masked.split(/\r?\n/);

  const allowPyName = (n, inClass) =>
    n === "__init__" ? inClass : !n.startsWith("_");

  const extractClassMembers = (classLine, classEndLine, childSymbols) => {
    /** @type {string[]} */
    const members = [];
    const baseIndent = (lines[classLine].match(/^([ \t]*)/)?.[1] || "").length;
    let bodyIndent = -1;

    const scanLineRange = (from, to) => {
      for (let i = from; i <= to && i < lines.length; i++) {
        const raw = lines[i];
        const trimmed = raw.trim();
        if (!trimmed) continue;
        const ind = (raw.match(/^([ \t]*)/)?.[1] || "").length;
        if (ind <= baseIndent) break;
        if (bodyIndent < 0) bodyIndent = ind;
        if (ind !== bodyIndent) continue;
        if (/^(?:async\s+)?def\s+/.test(trimmed)) {
          const collected = collectHeader(lines, i, ":");
          if (!collected) continue;
          const nameMatch = collected.header.match(
            /^(?:async\s+)?def\s+([A-Za-z_]\w*)/,
          );
          if (nameMatch && allowPyName(nameMatch[1], true)) {
            const sig = formatPyDef(collected.header);
            if (sig) members.push(sig);
          }
          i = collected.endLine;
        } else if (!trimmed.startsWith("@") && !trimmed.startsWith("class ")) {
          const field = formatPyField(trimmed);
          if (field) members.push(field);
        }
        if (members.length >= MAX_MEMBERS) break;
      }
    };

    if (childSymbols?.length) {
      for (const child of childSymbols) {
        if (members.length >= MAX_MEMBERS) break;
        if (!allowPyName(child.name, true)) continue;
        const trimmed = (lines[child.startLine] || "").trim();
        if (/^(?:async\s+)?def\s+/.test(trimmed)) {
          const collected = collectHeader(lines, child.startLine, ":");
          const sig = collected && formatPyDef(collected.header);
          if (sig) members.push(sig);
        } else {
          const field = formatPyField(trimmed);
          if (field) members.push(field);
        }
      }
    }
    if (!members.length) {
      scanLineRange(classLine + 1, classEndLine ?? lines.length - 1);
    }
    return members;
  };

  if (ref.exported === "*") {
    if (ref.typeProbe && docSymbols?.length) {
      const cls = docSymbols.find(
        (s) =>
          !s.name.startsWith("_") &&
          /^\s*class\s+/.test(lines[s.startLine] || ""),
      );
      if (cls) {
        const members = extractClassMembers(
          cls.startLine,
          cls.endLine,
          cls.children,
        );
        if (members.length) {
          return { name: cls.name, kind: "class", comment: "#", members };
        }
      }
    }
    /** @type {string[]} */
    const members = [];
    for (let i = 0; i < lines.length && members.length < MAX_MEMBERS; i++) {
      const raw = lines[i];
      if (/^[ \t]/.test(raw)) continue;
      const trimmed = raw.trim();
      if (/^(?:async\s+)?def\s+/.test(trimmed)) {
        const collected = collectHeader(lines, i, ":");
        if (!collected) continue;
        const nm = collected.header.match(/^(?:async\s+)?def\s+([A-Za-z_]\w*)/);
        if (nm && allowPyName(nm[1], false)) {
          const sig = formatPyDef(collected.header);
          if (sig) members.push(sig);
        }
        i = collected.endLine;
      } else if (/^class\s+([A-Za-z_]\w*)/.test(trimmed)) {
        const nm = trimmed.match(/^class\s+([A-Za-z_]\w*)/)?.[1];
        if (nm && allowPyName(nm, false)) {
          if (ref.typeProbe) {
            const clsMembers = extractClassMembers(
              i,
              lines.length - 1,
              undefined,
            );
            if (clsMembers.length) {
              return { name: nm, kind: "class", comment: "#", members: clsMembers };
            }
          }
          members.push("class " + nm);
        }
      }
    }
    if (members.length) {
      return { name: ref.name, kind: "module", comment: "#", members };
    }
    return undefined;
  }

  const targetName = ref.exported;
  if (!allowPyName(targetName, false)) return undefined;

  const sym = docSymbols?.find((s) => s.name === targetName);
  const startCandidates = sym ? [sym.startLine] : [];
  if (!startCandidates.length) {
    for (let i = 0; i < lines.length; i++) {
      if (/^[ \t]/.test(lines[i])) continue;
      const t = lines[i].trim();
      if (
        new RegExp(`^(?:(?:async\\s+)?def|class)\\s+${targetName}\\b`).test(t)
      ) {
        startCandidates.push(i);
        break;
      }
    }
  }

  for (const lineIdx of startCandidates) {
    const trimmed = (lines[lineIdx] || "").trim();
    if (/^(?:async\s+)?def\s+/.test(trimmed)) {
      const collected = collectHeader(lines, lineIdx, ":");
      const fn = collected && formatPyDef(collected.header, ref.name);
      if (fn)
        return { name: ref.name, kind: "def", comment: "#", fn, members: [] };
    } else if (/^class\s+/.test(trimmed)) {
      const members = extractClassMembers(lineIdx, sym?.endLine, sym?.children);
      if (members.length) {
        return { name: ref.name, kind: "class", comment: "#", members };
      }
    }
  }
  if (targetPath) {
    const base = path.basename(targetPath, ".py");
    const pkgDir = path.basename(path.dirname(targetPath));
    if (base === targetName || (base === "__init__" && pkgDir === targetName)) {
      return extractPython(
        source,
        { ...ref, exported: "*", namespace: true },
        docSymbols,
      );
    }
  }
  return undefined;
}

module.exports = { scanPython, pythonCandidates, extractPython };
