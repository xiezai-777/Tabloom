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
  extractBraceBody,
  splitTopLevel,
  lineStarts,
  collectHeader,
} = require("./lspCommon");

const RUST_STD = new Set(["std", "core", "alloc"]);
const RUST_SAFE = /^[A-Za-z0-9_&:<>()\[\],\s'*+?/-]+$/;

/**
 * Expand a Rust `use` tree segment like `crate::foo::{Bar, baz as qux}` into refs.
 * @param {string} text
 * @param {number} baseOffset
 * @param {string} prefix
 * @param {import("./lspCommon").LspRef[]} out
 */
function parseRustUseTree(text, baseOffset, prefix, out) {
  let i = 0;
  const n = text.length;
  while (i < n) {
    while (i < n && /[\s,]/.test(text[i])) i++;
    if (i >= n) break;
    const segStart = i;
    let brace = -1;
    let depth = 0;
    while (i < n) {
      const ch = text[i];
      if (ch === "{") {
        if (depth === 0) brace = i;
        depth++;
      } else if (ch === "}") {
        depth--;
        if (depth === 0) {
          i++;
          break;
        }
      } else if (depth === 0 && (ch === "," || ch === ";")) {
        break;
      }
      i++;
    }
    if (brace >= 0) {
      const head = text
        .slice(segStart, brace)
        .trim()
        .replace(/::\s*$/, "");
      const nextPrefix = prefix ? (head ? prefix + "::" + head : prefix) : head;
      const inner = text.slice(brace + 1, i - 1);
      parseRustUseTree(inner, baseOffset + brace + 1, nextPrefix, out);
    } else {
      const raw = text.slice(segStart, i).trim();
      if (!raw || raw === "*") continue;
      const asMatch = raw.match(
        /^([A-Za-z_]\w*(?:::[A-Za-z_]\w*)*)(?:\s+as\s+([A-Za-z_]\w*))?$/,
      );
      if (!asMatch) continue;
      const itemPath = asMatch[1];
      const alias = asMatch[2];
      const fullPath =
        itemPath === "self"
          ? prefix
          : prefix
            ? prefix + "::" + itemPath
            : itemPath;
      const parts = fullPath.split("::").filter(Boolean);
      if (!parts.length || RUST_STD.has(parts[0])) continue;
      const exported = parts[parts.length - 1];
      const local = alias || exported;
      const exportedIdx =
        itemPath === "self"
          ? segStart + text.slice(segStart, i).indexOf("self")
          : segStart +
            text.slice(segStart, i).indexOf(itemPath) +
            itemPath.lastIndexOf(exported);
      out.push({
        name: local,
        exported,
        module: fullPath,
        offset: baseOffset + Math.max(segStart, exportedIdx),
      });
    }
  }
}

/**
 * Scan Rust `mod` and `use` declarations and used refs with exact identifier offsets.
 * @param {string} _source
 * @param {string} masked
 * @param {[number, number][]} spans
 */
function scanRust(_source, masked, spans) {
  /** @type {import("./lspCommon").LspRef[]} */
  const rawRefs = [];
  let headerEnd = 0;
  let relevant = false;

  const modRe =
    /^[ \t]*(?:pub(?:\([^)]*\))?[ \t]+)?mod[ \t]+([A-Za-z_]\w*)[ \t]*;/gm;
  let m;
  while ((m = modRe.exec(masked))) {
    relevant = true;
    const stmtEnd = m.index + m[0].length;
    if (stmtEnd > headerEnd) headerEnd = stmtEnd;
    rawRefs.push({
      name: m[1],
      exported: "*",
      module: "mod:" + m[1],
      namespace: true,
      offset: m.index + m[0].lastIndexOf(m[1]),
    });
  }

  const useRe = /^[ \t]*(?:pub(?:\([^)]*\))?[ \t]+)?use[ \t]+([^;]+);/gm;
  while ((m = useRe.exec(masked))) {
    const tree = m[1];
    const stmtEnd = m.index + m[0].length;
    if (stmtEnd > headerEnd) headerEnd = stmtEnd;
    const treeStart = m.index + m[0].indexOf(tree);
    const beforeLen = rawRefs.length;
    parseRustUseTree(tree, treeStart, "", rawRefs);
    if (rawRefs.length > beforeLen) relevant = true;
  }

  const { used } = bodyWords(masked, headerEnd);
  const refs = rawRefs.filter((r) => used.has(r.name));

  const known = new Set(refs.map((r) => r.name));
  const recvRe = /\b([A-Za-z_]\w*)\s*\./g;
  recvRe.lastIndex = headerEnd;
  /** @type {Map<string, number>} */
  const receivers = new Map();
  while ((m = recvRe.exec(masked))) {
    const name = m[1];
    if (!known.has(name) && name !== "self" && name !== "Self") {
      receivers.set(name, m.index);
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
 * Deterministic Rust local module candidates as fallback when LSP is unavailable.
 * @param {string} file
 * @param {string} root
 * @param {import("./lspCommon").LspRef} ref
 */
function rustCandidates(file, root, ref) {
  const mod = ref.module || "";
  if (!mod) return [];
  const dir = path.dirname(file);
  if (mod.startsWith("mod:")) {
    const name = mod.slice(4);
    const stem = path.basename(file, ".rs");
    const base =
      stem === "mod" || stem === "lib" || stem === "main"
        ? dir
        : path.join(dir, stem);
    return [
      path.join(base, name + ".rs"),
      path.join(base, name, "mod.rs"),
    ].filter((p) => allowed(root, p));
  }
  const parts = mod.split("::").filter(Boolean);
  if (parts.length < 2 || RUST_STD.has(parts[0])) return [];
  const head = parts[0];
  const rest = parts.slice(1, -1);
  let base;
  if (head === "crate") {
    let cur = dir;
    while (cur && cur.length >= root.length) {
      if (path.basename(cur) === "src") {
        base = cur;
        break;
      }
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
    base = base || path.join(root, "src");
  } else if (head === "self") {
    base = dir;
  } else if (head === "super") {
    base = path.dirname(dir);
  } else {
    return [];
  }
  /** @type {string[]} */
  const out = [];
  for (let len = rest.length; len >= 1; len--) {
    const target = path.join(base, ...rest.slice(0, len));
    out.push(target + ".rs", path.join(target, "mod.rs"));
  }
  if (head === "crate") out.push(path.join(base, "lib.rs"));
  return out.filter((p) => allowed(root, p));
}

/** @param {string} text */
function stripRustAttrs(text) {
  return text.replace(/#!?\[[^\]]*\]/g, " ").replace(/\s+/g, " ").trim();
}

/**
 * Sanitize a Rust function/method signature header.
 * @param {string} header
 * @param {string} [alias]
 */
function formatRustFn(header, alias) {
  const clean = stripRustAttrs(header)
    .replace(/^pub(?:\([^)]*\))?\s+/, "")
    .replace(/\bwhere\b[\s\S]*$/, "")
    .trim();
  const m = clean.match(
    /^(?:(async)\s+)?(?:unsafe\s+)?(?:const\s+)?fn\s+([A-Za-z_]\w*(?:<[^<>]{1,60}>)?)\s*\(([\s\S]*)\)\s*(?:->\s*([\s\S]+))?$/,
  );
  if (!m) return undefined;
  const isAsync = Boolean(m[1]);
  const rawName = m[2];
  const name = alias ? rawName.replace(/^[A-Za-z_]\w*/, alias) : rawName;
  const params = m[3].replace(/\s+/g, " ").trim();
  if (params && (!RUST_SAFE.test(params) || params.length > 140))
    return undefined;
  const ret = m[4]?.replace(/\s+/g, " ").trim();
  if (ret && (!RUST_SAFE.test(ret) || ret.length > 80)) return undefined;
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
 * Extract Rust visible declarations (`pub` / `pub(crate)` / `pub(super)` items).
 * @param {string} source
 * @param {import("./lspCommon").LspRef} ref
 * @param {import("./symbolPaths").SafeDocumentSymbol[] | undefined} docSymbols
 */
function extractRust(source, ref, docSymbols) {
  const spans = scanSpans(source, "rust");
  if (!spans) return undefined;
  const masked = blankSpans(source, spans);
  const lines = masked.split(/\r?\n/);

  const isPub = (line) =>
    /^\s*pub(?:\(\s*(?:crate|super|self)\s*\))?\s+/.test(line);
  const starts = lineStarts(masked);

  const collectBodyFns = (body, requirePub) => {
    /** @type {string[]} */
    const out = [];
    let i = 0;
    const n = body.length;
    while (i < n && out.length < MAX_MEMBERS) {
      while (i < n && /\s/.test(body[i])) i++;
      if (body[i] === "#" && body[i + 1] === "[") {
        const end = body.indexOf("]", i + 2);
        if (end < 0) break;
        i = end + 1;
        continue;
      }
      const rest = body.slice(i);
      const fnStart = rest.match(
        /^(?:pub(?:\(\s*(?:crate|super|self)\s*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?(?:const\s+)?fn\s+[A-Za-z_]\w*/,
      );
      if (fnStart) {
        let j = i;
        let paren = 0;
        let bracket = 0;
        let angle = 0;
        let stop = -1;
        while (j < n) {
          const ch = body[j];
          if (ch === "(") paren++;
          else if (ch === ")") paren = Math.max(0, paren - 1);
          else if (ch === "[") bracket++;
          else if (ch === "]") bracket = Math.max(0, bracket - 1);
          else if (ch === "<") angle++;
          else if (ch === ">" && body[j - 1] !== "-")
            angle = Math.max(0, angle - 1);
          else if (
            (ch === "{" || ch === ";") &&
            paren === 0 &&
            bracket === 0 &&
            angle === 0
          ) {
            stop = j;
            break;
          }
          j++;
        }
        if (stop < 0) break;
        const header = body.slice(i, stop);
        if (!requirePub || isPub(header)) {
          const sig = formatRustFn(header);
          if (sig) out.push(sig);
        }
        if (body[stop] === "{") {
          const block = extractBraceBody(body, stop);
          i = block ? block.closeIdx + 1 : stop + 1;
        } else {
          i = stop + 1;
        }
        continue;
      }
      if (body[i] === "{") {
        const block = extractBraceBody(body, i);
        i = block ? block.closeIdx + 1 : i + 1;
      } else {
        i++;
      }
    }
    return out;
  };

  const collectImplMethods = (typeName) => {
    /** @type {string[]} */
    const methods = [];
    const implRe = new RegExp(
      `^\\s*impl(?:<[^<>]{1,60}>)?\\s+(?:([A-Za-z_]\\w*(?:::[A-Za-z_]\\w*)*(?:<[^<>]{1,60}>)?)\\s+for\\s+)?${typeName}(?:<[^<>]{1,60}>)?\\s*(?:where\\b[^{]*)?\\{`,
    );
    for (let i = 0; i < lines.length && methods.length < MAX_MEMBERS; i++) {
      const m = lines[i].match(implRe);
      if (!m) continue;
      const isTraitImpl = Boolean(m[1]);
      const block = extractBraceBody(masked, starts[i] || 0);
      if (!block) continue;
      for (const sig of collectBodyFns(block.body, !isTraitImpl)) {
        if (methods.length >= MAX_MEMBERS) break;
        methods.push(sig);
      }
    }
    return methods;
  };

  const collectRustBlock = (startLine, kind) => {
    /** @type {string[]} */
    const members = [];
    const block = extractBraceBody(masked, starts[startLine] || 0);
    if (!block) return members;
    if (kind === "trait") return collectBodyFns(block.body, false);
    for (const seg of splitTopLevel(block.body, ",", true)) {
      if (members.length >= MAX_MEMBERS) break;
      const t = stripRustAttrs(seg);
      if (!t) continue;
      if (kind === "struct") {
        if (!isPub(t)) continue;
        const fm = t
          .replace(/^pub(?:\([^)]*\))?\s+/, "")
          .match(/^([A-Za-z_]\w*)\s*:\s*(.+)$/);
        if (fm && RUST_SAFE.test(fm[2]) && fm[2].length <= 80) {
          members.push(fm[1] + ": " + fm[2].trim());
        }
      } else if (kind === "enum") {
        const vm = t
          .replace(/\s*=\s*.*$/, "")
          .match(/^([A-Za-z_]\w*(?:\([^)]{1,60}\))?)$/);
        if (vm && RUST_SAFE.test(vm[1])) members.push(vm[1]);
      }
    }
    return members;
  };

  const extractNamedItem = (targetName, outName) => {
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!isPub(line)) continue;
      const fnRe = new RegExp(
        `^\\s*pub(?:\\([^)]*\\))?\\s+(?:async\\s+)?(?:unsafe\\s+)?(?:const\\s+)?fn\\s+${targetName}\\b`,
      );
      if (fnRe.test(line)) {
        const collected = collectHeader(lines, i, "{;", 8, true);
        const fn = collected && formatRustFn(collected.header, outName);
        if (fn) {
          return { name: outName, kind: "fn", comment: "//", fn, members: [] };
        }
      }
      const typeRe = new RegExp(
        `^\\s*pub(?:\\([^)]*\\))?\\s+(struct|trait|enum)\\s+${targetName}\\b`,
      );
      const tm = line.match(typeRe);
      if (tm) {
        const kind = tm[1];
        const blockMembers =
          line.includes("{") || lines[i + 1]?.trim().startsWith("{")
            ? collectRustBlock(i, kind)
            : [];
        const implMembers =
          kind === "struct" || kind === "enum"
            ? collectImplMethods(targetName)
            : [];
        const members = [...implMembers, ...blockMembers].slice(0, MAX_MEMBERS);
        if (members.length) {
          return { name: outName, kind, comment: "//", members };
        }
      }
    }
    return undefined;
  };

  if (ref.exported === "*") {
    if (ref.typeProbe) {
      const sym = docSymbols?.find(
        (s) => !s.isImpl && isPub(lines[s.startLine] || ""),
      );
      if (sym) {
        const res = extractNamedItem(sym.name, sym.name);
        if (res) return res;
      }
      for (let i = 0; i < lines.length; i++) {
        if (!isPub(lines[i])) continue;
        const m = lines[i].match(
          /^\s*pub(?:\([^)]*\))?\s+(?:struct|trait|enum)\s+([A-Za-z_]\w*)/,
        );
        if (m) {
          const res = extractNamedItem(m[1], m[1]);
          if (res) return res;
        }
      }
      return undefined;
    }
    /** @type {string[]} */
    const members = [];
    for (let i = 0; i < lines.length && members.length < MAX_MEMBERS; i++) {
      const line = lines[i];
      if (!isPub(line)) continue;
      if (
        /^\s*pub(?:\([^)]*\))?\s+(?:async\s+)?(?:unsafe\s+)?(?:const\s+)?fn\s+/.test(
          line,
        )
      ) {
        const collected = collectHeader(lines, i, "{;", 8, true);
        const sig = collected && formatRustFn(collected.header);
        if (sig) members.push(sig);
        if (collected) i = collected.endLine;
      } else {
        const tm = line.match(
          /^\s*pub(?:\([^)]*\))?\s+(struct|trait|enum)\s+([A-Za-z_]\w*)/,
        );
        if (tm) members.push(tm[1] + " " + tm[2]);
      }
    }
    if (members.length) {
      return { name: ref.name, kind: "mod", comment: "//", members };
    }
    return undefined;
  }

  return extractNamedItem(ref.exported, ref.name);
}

module.exports = { scanRust, rustCandidates, extractRust };
