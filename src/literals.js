// @ts-check
"use strict";

// Only the delimiter matters. Never copy regexp or template contents into tokens.
/** @param {string} source @param {number} start */
function regexEnd(source, start) {
  let cls = false;
  for (let i = start + 1; i < source.length; i++) {
    const c = source[i];
    if (c === "\n" || c === "\r") break;
    if (c === "\\") {
      i++;
      continue;
    }
    if (c === "[") cls = true;
    if (c === "]") cls = false;
    if (c === "/" && !cls) {
      while (/[a-z]/i.test(source.charAt(i + 1))) i++;
      return i + 1;
    }
  }
  return -1;
}
/** @param {string} prev @param {string} next */
function startsRegex(prev, next) {
  if (prev === "<" || next === ">") return false;
  return (
    !prev ||
    /^(?:return|yield|throw|case|delete|void|typeof|instanceof|in|of|await|else|do|=>|[=(:,;!?&|+*%~^\[{}-])$/.test(
      prev,
    )
  );
}
/** @param {string} text @param {number} start @param {number} depth @returns {number} */
function templateEnd(text, start, depth = 0) {
  if (depth > 32) return -1;
  let braces = 0,
    prev = "";
  const parts =
    /\s+|\/\/[^\n\r]*|\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|[\w$]+|=>|\+\+|--|./y;
  for (let i = start + 1; i < text.length; ) {
    const c = text[i];
    if (!braces) {
      if (c === "\\") {
        i += 2;
        continue;
      }
      if (c === "`") return i + 1;
      if (c === "$" && text[i + 1] === "{") {
        braces = 1;
        prev = "";
        i += 2;
        continue;
      }
      i++;
      continue;
    }
    parts.lastIndex = i;
    const m = parts.exec(text);
    if (!m) return -1;
    const s = m[0];
    if (s === "`" || (s === "/" && startsRegex(prev, text[i + 1]))) {
      i = s === "`" ? templateEnd(text, i, depth + 1) : regexEnd(text, i);
      if (i < 0) return -1;
      prev = "#";
      continue;
    }
    i = parts.lastIndex;
    if (/^\s|^\/[*/]/.test(s)) continue;
    if (s === "'" || s === '"') return -1;
    if (s === "{") braces++;
    if (s === "}") braces--;
    prev = s;
  }
  return -1;
}
module.exports = { regexEnd, startsRegex, templateEnd };
