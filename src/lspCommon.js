// @ts-check
"use strict";

const MAX_SOURCE = 192 * 1024;
const MAX_REFS = 48;
const MAX_MEMBERS = 80;
const IDENT = /^[A-Za-z_]\w*$/;

/**
 * @typedef {{
 *   name: string,
 *   exported: string,
 *   offset: number,
 *   module?: string,
 *   namespace?: boolean,
 *   samePkg?: boolean,
 *   typeProbe?: boolean,
 *   implicit?: boolean,
 *   member?: string
 * }} LspRef
 */

/**
 * Scan string and comment spans so ranking, imports and editing never read literals.
 * @param {string} source
 * @param {string} languageId
 * @returns {[number, number][] | undefined}
 */
function scanSpans(source, languageId) {
  /** @type {[number, number][]} */
  const spans = [];
  const n = source.length;
  let i = 0;

  if (languageId === "python") {
    while (i < n) {
      const ch = source[i];
      if (ch === "#") {
        const start = i;
        while (i < n && source[i] !== "\n") i++;
        spans.push([start, i]);
        continue;
      }
      const qStart = i;
      if (/[rRbBuUfF]/.test(ch)) {
        let j = i + 1;
        if (j < n && /[rRbBuUfF]/.test(source[j])) j++;
        if (j < n && (source[j] === '"' || source[j] === "'")) i = j;
        else {
          i++;
          continue;
        }
      }
      if (source[i] === '"' || source[i] === "'") {
        const q = source[i];
        const triple = source[i + 1] === q && source[i + 2] === q;
        i += triple ? 3 : 1;
        let closed = false;
        while (i < n) {
          if (source[i] === "\\") {
            i += 2;
            continue;
          }
          if (triple) {
            if (
              source[i] === q &&
              source[i + 1] === q &&
              source[i + 2] === q
            ) {
              i += 3;
              closed = true;
              break;
            }
          } else if (source[i] === q) {
            i++;
            closed = true;
            break;
          } else if (source[i] === "\n") {
            return undefined;
          }
          i++;
        }
        if (!closed) return undefined;
        spans.push([qStart, i]);
        continue;
      }
      i++;
    }
    return spans;
  }

  if (languageId === "go") {
    while (i < n) {
      const ch = source[i];
      if (ch === "/" && source[i + 1] === "/") {
        const start = i;
        i += 2;
        while (i < n && source[i] !== "\n") i++;
        spans.push([start, i]);
        continue;
      }
      if (ch === "/" && source[i + 1] === "*") {
        const start = i;
        const end = source.indexOf("*/", i + 2);
        if (end < 0) return undefined;
        i = end + 2;
        spans.push([start, i]);
        continue;
      }
      if (ch === "`") {
        const start = i;
        const end = source.indexOf("`", i + 1);
        if (end < 0) return undefined;
        i = end + 1;
        spans.push([start, i]);
        continue;
      }
      if (ch === '"' || ch === "'") {
        const start = i++;
        let closed = false;
        while (i < n) {
          if (source[i] === "\\") {
            i += 2;
            continue;
          }
          if (source[i] === ch) {
            i++;
            closed = true;
            break;
          }
          if (source[i] === "\n") return undefined;
          i++;
        }
        if (!closed) return undefined;
        spans.push([start, i]);
        continue;
      }
      i++;
    }
    return spans;
  }

  // Rust
  while (i < n) {
    const ch = source[i];
    if (ch === "/" && source[i + 1] === "/") {
      const start = i;
      i += 2;
      while (i < n && source[i] !== "\n") i++;
      spans.push([start, i]);
      continue;
    }
    if (ch === "/" && source[i + 1] === "*") {
      const start = i;
      let depth = 1;
      i += 2;
      while (i < n && depth > 0) {
        if (source[i] === "/" && source[i + 1] === "*") {
          depth++;
          i += 2;
        } else if (source[i] === "*" && source[i + 1] === "/") {
          depth--;
          i += 2;
        } else i++;
      }
      if (depth > 0) return undefined;
      spans.push([start, i]);
      continue;
    }
    if (
      (ch === "r" || (ch === "b" && source[i + 1] === "r")) &&
      (i === 0 || !/[\w]/.test(source[i - 1]))
    ) {
      let j = ch === "b" ? i + 2 : i + 1;
      let hashes = 0;
      while (j < n && source[j] === "#") {
        hashes++;
        j++;
      }
      if (source[j] === '"') {
        const start = i;
        const closing = '"' + "#".repeat(hashes);
        const end = source.indexOf(closing, j + 1);
        if (end < 0) return undefined;
        i = end + closing.length;
        spans.push([start, i]);
        continue;
      }
    }
    if (
      (ch === "b" || ch === "c") &&
      source[i + 1] === '"' &&
      (i === 0 || !/[\w]/.test(source[i - 1]))
    ) {
      const start = i;
      i += 2;
      let closed = false;
      while (i < n) {
        if (source[i] === "\\") {
          i += 2;
          continue;
        }
        if (source[i] === '"') {
          i++;
          closed = true;
          break;
        }
        i++;
      }
      if (!closed) return undefined;
      spans.push([start, i]);
      continue;
    }
    if (ch === '"') {
      const start = i++;
      let closed = false;
      while (i < n) {
        if (source[i] === "\\") {
          i += 2;
          continue;
        }
        if (source[i] === '"') {
          i++;
          closed = true;
          break;
        }
        i++;
      }
      if (!closed) return undefined;
      spans.push([start, i]);
      continue;
    }
    if (ch === "'") {
      // Distinguish Rust char literals ('a', '\n', '\u{1f}') from lifetimes ('a, 'static).
      const charMatch = source
        .slice(i, i + 16)
        .match(
          /^'(?:\\(?:u\{[0-9a-fA-F_]{1,6}\}|x[0-9a-fA-F]{2}|.)|[^'\\\r\n])'/,
        );
      if (charMatch) {
        spans.push([i, i + charMatch[0].length]);
        i += charMatch[0].length;
        continue;
      }
    }
    i++;
  }
  return spans;
}

/**
 * Replace all span bytes with spaces (preserving newlines and exact byte offsets).
 * @param {string} source
 * @param {[number, number][]} spans
 */
function blankSpans(source, spans) {
  if (!spans.length) return source;
  let out = "";
  let pos = 0;
  for (const [a, b] of spans) {
    out += source.slice(pos, a);
    out += source.slice(a, b).replace(/[^\r\n]/g, " ");
    pos = b;
  }
  return out + source.slice(pos);
}

/**
 * Find word set and first offset map in masked code after headerEnd.
 * @param {string} masked
 * @param {number} from
 */
function bodyWords(masked, from) {
  /** @type {Set<string>} */
  const used = new Set();
  /** @type {Map<string, number>} */
  const firstOffset = new Map();
  const re = /[A-Za-z_]\w*/g;
  re.lastIndex = from;
  let m;
  while ((m = re.exec(masked))) {
    const w = m[0];
    used.add(w);
    if (!firstOffset.has(w)) firstOffset.set(w, m.index);
  }
  return { used, firstOffset };
}

/**
 * Clean a parameter list by removing default values (`= ...`) while preserving types.
 * Never allows string/char literals or unsafe tokens through.
 * @param {string} raw
 * @param {RegExp} safeCharRe
 */
function stripParamDefaults(raw, safeCharRe) {
  const text = raw.replace(/\s+/g, " ").trim();
  if (!text) return "";
  /** @type {string[]} */
  const out = [];
  let i = 0;
  const n = text.length;
  while (i < n) {
    let seg = "";
    let depth = 0;
    let inDefault = false;
    while (i < n) {
      const ch = text[i];
      if (ch === "(" || ch === "[" || ch === "{" || ch === "<") {
        depth++;
        if (!inDefault) seg += ch;
      } else if (ch === ")" || ch === "]" || ch === "}" || ch === ">") {
        depth = Math.max(0, depth - 1);
        if (!inDefault) seg += ch;
      } else if (ch === "," && depth === 0) {
        i++;
        break;
      } else if (ch === "=" && depth === 0 && !inDefault) {
        inDefault = true;
      } else if (!inDefault) {
        seg += ch;
      }
      i++;
    }
    const clean = seg.replace(/\s+/g, " ").trim();
    if (!clean) continue;
    if (!safeCharRe.test(clean) || clean.length > 80) return undefined;
    out.push(clean);
  }
  return out.join(", ");
}

/**
 * Extract the balanced inner substring inside `{ ... }` starting from the first `{` at or after `from`.
 * Returns `{ body, closeIdx }` or `undefined` if unbalanced.
 * @param {string} text
 * @param {number} from
 */
function extractBraceBody(text, from) {
  const open = text.indexOf("{", from);
  if (open < 0) return undefined;
  let depth = 1;
  for (let i = open + 1; i < text.length; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}") {
      depth--;
      if (depth === 0) return { body: text.slice(open + 1, i), closeIdx: i };
    }
  }
  return undefined;
}

/**
 * Split a string by a top-level delimiter (outside balanced (), [], {}, <>).
 * @param {string} text
 * @param {string} sepChars
 * @param {boolean} [trackAngle]
 */
function splitTopLevel(text, sepChars, trackAngle = false) {
  /** @type {string[]} */
  const parts = [];
  let start = 0;
  let paren = 0;
  let bracket = 0;
  let brace = 0;
  let angle = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "(") paren++;
    else if (ch === ")") paren = Math.max(0, paren - 1);
    else if (ch === "[") bracket++;
    else if (ch === "]") bracket = Math.max(0, bracket - 1);
    else if (ch === "{") brace++;
    else if (ch === "}") brace = Math.max(0, brace - 1);
    else if (trackAngle && ch === "<") angle++;
    else if (trackAngle && ch === ">" && text[i - 1] !== "-")
      angle = Math.max(0, angle - 1);
    else if (
      sepChars.includes(ch) &&
      paren === 0 &&
      bracket === 0 &&
      brace === 0 &&
      angle === 0
    ) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

/**
 * Compute starting character offset of each line in `text`.
 * @param {string} text
 */
function lineStarts(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\n") starts.push(i + 1);
  }
  return starts;
}

/**
 * Read a header starting at `startLine` until one of `stopChars` at balanced bracket depth.
 * Operates on masked lines (comments/strings already blanked to spaces!).
 * @param {string[]} lines
 * @param {number} startLine
 * @param {string} stopChars
 * @param {number} [maxLines]
 * @param {boolean} [trackAngle]
 */
function collectHeader(
  lines,
  startLine,
  stopChars,
  maxLines = 10,
  trackAngle = false,
) {
  let buf = "";
  let paren = 0;
  let bracket = 0;
  let angle = 0;
  const limit = Math.min(lines.length, startLine + maxLines);
  for (let i = startLine; i < limit; i++) {
    const line = lines[i];
    for (let j = 0; j < line.length; j++) {
      const ch = line[j];
      if (ch === "(") paren++;
      else if (ch === ")") paren = Math.max(0, paren - 1);
      else if (ch === "[") bracket++;
      else if (ch === "]") bracket = Math.max(0, bracket - 1);
      else if (trackAngle && ch === "<") angle++;
      else if (trackAngle && ch === ">" && line[j - 1] !== "-")
        angle = Math.max(0, angle - 1);
      if (
        stopChars.includes(ch) &&
        paren === 0 &&
        bracket === 0 &&
        angle === 0
      ) {
        return { header: buf.replace(/\s+/g, " ").trim(), endLine: i };
      }
      buf += ch;
    }
    buf += " ";
  }
  return undefined;
}

module.exports = {
  MAX_SOURCE,
  MAX_REFS,
  MAX_MEMBERS,
  IDENT,
  scanSpans,
  blankSpans,
  bodyWords,
  stripParamDefaults,
  extractBraceBody,
  splitTopLevel,
  lineStarts,
  collectHeader,
};
