// @ts-check
"use strict";

const { Script } = require("node:vm");
const js = /^(?:javascript|js)$/;
const python = /^(?:python|py)$/;
const declaration =
  /^\s*(?:\/\/|\/\*|#|(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function|def|class|fn|func)\s+|(?:export\s+)?(?:const|let|var)\s+.*=>)/;

// Match whole trailing source lines. Never collapse repeated ordinary statements.
function stripEcho(text, prefix, streaming = false) {
  const before = prefix.replace(/\r\n?/g, "\n").split("\n").slice(-14);
  const last = before.at(-1);
  const blank = !last.trim();
  if (blank) before.pop();
  const lines = text.split("\n");
  // An SSE event can stop partway through a repeated comment + declaration.
  if (streaming && declaration.test(lines[0]) && lines.length > 1) {
    const done = lines.slice(0, -1);
    if (
      before.some(
        (_, i) =>
          i + done.length <= before.length &&
          done.every((line, j) => before[i + j].trim() === line.trim()),
      )
    )
      return "";
  }
  for (let n = Math.min(before.length, lines.length); n; n--) {
    const source = before.slice(-n);
    if (!source.some((line) => declaration.test(line))) continue;
    if (!source.every((line, i) => line.trim() === lines[i].trim())) continue;
    text = (blank ? "" : "\n") + lines.slice(n).join("\n");
    break;
  }
  if (last && (blank || last.trim().length >= 3) && text.startsWith(last))
    return text.slice(last.length);
  return text;
}

// Record paired delimiters so a suffix match cannot separate a pair.
// Ignore delimiters inside strings, comments and common JS regex literals.
function scan(source, language, boundary) {
  const stack = [],
    pairs = [];
  const py = python.test(language);
  let mismatch = false,
    extra = 0;
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (py ? c === "#" : source.startsWith("//", i)) {
      const end = source.indexOf("\n", i);
      if (end < 0) break;
      i = end;
    } else if (!py && source.startsWith("/*", i)) {
      const end = source.indexOf("*/", i + 2);
      if (end < 0) break;
      i = end + 1;
    } else if (c === '"' || c === "'" || c === "`") {
      const start = i;
      const quote = py && source.startsWith(c.repeat(3), i) ? c.repeat(3) : c;
      i += quote.length;
      while (i < source.length && !source.startsWith(quote, i)) {
        if (source[i] === "\\") i++;
        i++;
      }
      if (i < source.length) {
        i += quote.length - 1;
        pairs.push([start, i]);
      }
    } else if (
      c === "/" &&
      /^(?:javascript|typescript|js|ts)/.test(language) &&
      /(?:^|[=(:,!;\[?]|\breturn)\s*$/.test(
        source.slice(Math.max(0, i - 24), i),
      )
    ) {
      const re = /^\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\[\n])+\//.exec(
        source.slice(i),
      );
      if (re) i += re[0].length - 1;
    } else if (
      boundary &&
      c === ";" &&
      !stack.some((j) => source[j] === "(") &&
      /^[ \t]*(?!\/\/|\/\*)[^\s}]/.test(source.slice(i + 1))
    ) {
      boundary.joins++;
    } else if ("([{".includes(c)) stack.push(i);
    else if (")]}".includes(c)) {
      if (boundary && c === ")" && /[a-zA-Z_$]/.test(source[i + 1] || ""))
        boundary.joins++;
      if (!stack.length) {
        if (boundary) boundary.closes += c;
        extra++;
        continue;
      }
      const open = stack.pop();
      if ("([{".indexOf(source[open]) !== ")]}".indexOf(c)) mismatch = true;
      else pairs.push([open, i]);
    }
  }
  if (boundary) boundary.opens = stack.map((i) => source[i]).join("");
  return { pairs, mismatch, extra, open: stack.length };
}

function stripSuffix(text, tail, ctx) {
  if (!tail || !text) return text;
  if (/^[)\]}]+;/.test(tail) && text.endsWith(";")) text = text.slice(0, -1);
  const prefix = ctx.prefix;
  let pairs;
  for (let n = Math.min(text.length, tail.length); n > 0; n--) {
    const cut = text.length - n;
    if (text[cut] !== tail[0] || !tail.startsWith(text.slice(cut))) continue;
    const overlap = text.slice(cut);
    if (n < 3 && !/^[)\]};,>'"]+$/.test(overlap.trim())) continue;
    pairs ??= scan(prefix + text, ctx.language).pairs;
    const boundary = prefix.length + cut;
    const paired = pairs.findLast(
      ([a, b]) => a >= prefix.length && a < boundary && b >= boundary,
    );
    if (paired) {
      // Keep every inner closer. Only the remaining outer closers and
      // terminator can be supplied by the editor's suffix.
      if (/^[)\]}]+;?$/.test(overlap))
        return text.slice(0, paired[1] - prefix.length + 1);
      continue;
    }
    return text.slice(0, cut);
  }
  return text;
}

// Parse only, never execute. Skip incomplete surrounding JS fragments unless
// replacing the gap with a simple expression yields a valid statement.
function parses(source) {
  try {
    new Script("async function* __completion__(){\n" + source + "\n}");
    return true;
  } catch {
    return false;
  }
}
// A selected block can start or end inside a call. Preserve the exact
// unmatched delimiters at its boundaries rather than requiring a full program.
function safeEdit(before, after, language) {
  const shape = (text) => {
    const edge = { opens: "", closes: "", joins: 0 };
    const { mismatch } = scan(text, language, edge);
    return { ...edge, mismatch };
  };
  const a = shape(before),
    b = shape(after);
  if (
    b.mismatch ||
    a.opens !== b.opens ||
    a.closes !== b.closes ||
    b.joins > a.joins
  )
    return false;
  if (js.test(language) && parses(before) && !parses(after)) return false;
  return true;
}

// Only consume leading comments. Stop at the first code token, including
// strings containing comment markers. A block can span several SSE chunks.
function commentOnly(text, language) {
  const hash =
    /^(python|py|ruby|shellscript|bash|powershell|perl|r|yaml|julia|php|dockerfile|makefile|elixir|coffeescript)$/.test(
      language,
    );
  const dash = /^(sql|plsql|lua|haskell)$/.test(language);
  const markup = /^(html|xml|vue|svelte|markdown)$/.test(language);
  const slash =
    (!hash && !dash && !/^(html|xml|css|markdown)$/.test(language)) ||
    language === "php";
  const block = slash || /^(css|sql|plsql)$/.test(language);
  const markers = [];
  if (block) markers.push(["/*", "*/"]);
  if (markup) markers.push(["<!--", "-->"]);
  if (language === "lua") markers.push(["--[[", "]]"]);
  if (language === "haskell") markers.push(["{-", "-}"]);
  if (language === "powershell") markers.push(["<#", "#>"]);
  if (language === "julia") markers.push(["#=", "=#"]);
  if (hash) markers.push(["#", "\n"]);
  if (dash) markers.push(["--", "\n"]);
  if (slash) markers.push(["//", "\n"]);
  let i = 0;
  while (i < text.length) {
    if (/\s/.test(text[i])) {
      i++;
      continue;
    }
    const marker = markers.find(([open]) => text.startsWith(open, i));
    // A split opening delimiter (e.g. "/" then "*") is not code yet.
    if (!marker)
      return markers.some(([open]) => open.startsWith(text.slice(i)));
    const [open, end] = marker;
    const close = text.indexOf(end, i + open.length);
    if (close < 0) return true;
    i = close + end.length;
  }
  return true;
}

function plausible(text, ctx) {
  const { prefix, suffix, language } = ctx;
  if (
    !/^(?:javascript|js|typescript|ts|python|py|java|c|cpp|csharp|go|rust)$/.test(
      language,
    )
  )
    return true;
  const before = prefix.split(/\r?\n/).pop();
  const after = suffix.split(/\r?\n/, 1)[0];
  const result = before + text + after;
  if (result.length > 8192) return true;
  const current = scan(result, language);
  if (js.test(language) && !current.open && !current.extra) {
    if (parses(result)) return true;
    // These require a surrounding loop, class, switch or module.
    if (
      /\b(?:break|continue|super|case|default|import|export)\b|#\w/.test(result)
    )
      return true;
    if (parses(before + "undefined" + after)) return false;
  }
  if (current.mismatch || current.extra) {
    const baseline = scan(before + after, language);
    if (
      (current.mismatch && !baseline.mismatch) ||
      current.extra > baseline.extra + scan(prefix, language).open
    )
      return false;
  }
  // A completed expression before an existing terminator must not add an unclosed pair.
  if (
    current.open &&
    /^\s*[)\]};]/.test(after) &&
    current.open > scan(before + after, language).open &&
    !/[[{(]\s*$/.test(text)
  )
    return false;
  return true;
}

// Extend only the block that is still open at the configured limit. Never
// manufacture a delimiter or take a following declaration from the model.
const EXTRA_LINES = 4;
function blockLines(lines, limit, language) {
  if (lines.length <= limit) return limit;
  const bounded = lines.slice(0, limit + EXTRA_LINES);
  if (python.test(language)) {
    const header = bounded
      .slice(0, limit)
      .find((l) => /^\s*(?:async\s+)?(?:def|class)\s/.test(l));
    if (!header) return limit;
    const indent = header.search(/\S/);
    const end = bounded.findIndex(
      (l, i) =>
        i > bounded.indexOf(header) && l.trim() && l.search(/\S/) <= indent,
    );
    if (end >= 0) return Math.max(limit, end);
    const body = bounded.slice(bounded.indexOf(header) + 1);
    const code = body.filter((l) => l.trim() && !/^\s*#/.test(l));
    const last = code.at(-1);
    if (
      !last ||
      last.search(/\S/) <= indent ||
      last.search(/\S/) !== code[0].search(/\S/) ||
      !/^\s*(?:return|raise|pass)\b/.test(last) ||
      /(?:\\|[+*/=,-])\s*$/.test(last) ||
      scan(code.join("\n"), language).open
    )
      return limit;
    return Math.max(limit, bounded.lastIndexOf(last) + 1);
  }
  if (
    !/^(javascript|typescript|js|ts|javascriptreact|typescriptreact|java|c|cpp|csharp|go|rust|php|kotlin|swift)$/.test(
      language,
    )
  )
    return limit;
  const source = bounded.join("\n");
  const boundary = bounded.slice(0, limit).join("\n").length;
  const { pairs, mismatch } = scan(source, language);
  if (mismatch) return limit;
  let last = -1;
  for (const [start, end] of pairs) {
    if (source[start] === "{" && start < boundary && end >= boundary)
      last = Math.max(last, end);
  }
  if (last < 0 || !/^\s*;?\s*$/.test(source.slice(last + 1).split("\n", 1)[0]))
    return limit;
  return source.slice(0, last + 1).split("\n").length;
}

// Close at a confirmed syntax boundary for full/header block completions.
// Strictly obeys explicit user line limits and truncates conservatively when
// block closure cannot be confirmed.
function blockBoundaryLines(lines, limit, ctx, explicitMaxLines = false) {
  const language = ctx?.language || "";
  const maxEnd = explicitMaxLines ? limit : limit + EXTRA_LINES;
  const bounded = lines.slice(0, maxEnd);
  const lastLine = (ctx?.prefix || "").split(/\r?\n/).pop() || "";

  if (python.test(language) && /^[ \t]*(?:async\s+)?(?:def|class)\b.*:\s*$/.test(lastLine)) {
    const headerIndent = lastLine.search(/\S/);
    const dedent = bounded.findIndex(
      (l, i) => i > 0 && l.trim() && l.search(/\S/) <= headerIndent,
    );
    if (dedent >= 0) return Math.min(explicitMaxLines ? limit : maxEnd, dedent);
    if (explicitMaxLines || lines.length <= limit) return limit;
    const code = bounded.filter((l) => l.trim() && !/^\s*#/.test(l));
    const last = code.at(-1);
    if (
      !last ||
      last.search(/\S/) <= headerIndent ||
      last.search(/\S/) !== code[0].search(/\S/) ||
      !/^\s*(?:return|raise|pass)\b/.test(last) ||
      /(?:\\|[+*/=,-])\s*$/.test(last) ||
      scan(code.join("\n"), language).open
    )
      return limit;
    return Math.max(limit, bounded.lastIndexOf(last) + 1);
  }

  if (
    /^(javascript|typescript|js|ts|javascriptreact|typescriptreact|java|c|cpp|csharp|go|rust|php|kotlin|swift)$/.test(
      language,
    ) &&
    /\{\s*$/.test(lastLine)
  ) {
    const source = "{\n" + bounded.join("\n");
    const { pairs, mismatch } = scan(source, language);
    if (!mismatch) {
      const closing = pairs.find(([start]) => start === 0);
      if (closing) {
        const endPos = closing[1];
        const tail = source.slice(endPos + 1).split("\n", 1)[0];
        if (/^\s*;?\s*$/.test(tail)) {
          const closedLines = source.slice(2, endPos + 1).split("\n").length;
          return explicitMaxLines ? Math.min(limit, closedLines) : closedLines;
        }
      }
    }
    return limit;
  }

  if (explicitMaxLines) return limit;
  return blockLines(lines, limit, language);
}

module.exports = {
  stripEcho,
  stripSuffix,
  plausible,
  safeEdit,
  commentOnly,
  blockLines,
  blockBoundaryLines,
  EXTRA_LINES,
};
