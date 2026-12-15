// @ts-check
"use strict";
const ident = /^[A-Za-z_$][\w$]*$/;
const { regexEnd, startsRegex, templateEnd } = require("./literals");
const lex =
  /\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|"""[\s\S]*?(?:"""|$)|"(?:\\[\s\S]|[^"\\])*("|$)|'(?:\\[\s\S]|[^'\\])*('|$)|[A-Za-z_$][\w$]*|\.\.\.|=>|\+\+|--|\S/g;

// Retain import specifiers and source offsets, never literal bodies.
function scan(source, java) {
  if (source.length > 196608 || /[\0\uFFFD]|\\u+[0-9a-f]{4}/i.test(source))
    return;
  const offsets = new Map();
  const tokens = [],
    spans = [];
  let headerEnd = 0,
    header = true,
    inImport = false;
  const lexer = new RegExp(lex);
  let m,
    tag = "",
    jsxText = false;
  const elements = [];
  const lastClosingTag = java ? -1 : source.lastIndexOf("</");
  let braces = 0;
  while (lexer.lastIndex < source.length) {
    if (jsxText) {
      // Quotes, slashes and backticks in JSX text are not JS delimiters.
      const start = lexer.lastIndex;
      while (
        lexer.lastIndex < source.length &&
        !"<{".includes(source[lexer.lastIndex])
      )
        lexer.lastIndex++;
      if (lexer.lastIndex > start) spans.push([start, lexer.lastIndex]);
      jsxText = false;
    }
    m = lexer.exec(source);
    if (!m) break;
    const s = m[0];
    if (!java) {
      if (header && !inImport && s === ";" && !tokens.length) continue;
      if (
        header &&
        !inImport &&
        /^["']use (?:client|server|strict)["']$/.test(s)
      )
        continue;
      if (s === "<" && source[lexer.lastIndex] === "/" && elements.length)
        tag = "close";
      else if (
        s === "<" &&
        /[A-Za-z>]/.test(source.charAt(lexer.lastIndex)) &&
        (elements.length ||
          ["return", "=>", "=", ":", "(", "[", ",", "?", "&", "|"].includes(
            tokens.at(-1),
          ))
      )
        tag = "open";
      if (s === "{") braces++;
      if (s === "}") {
        braces--;
        if (elements.at(-1) === braces) jsxText = true;
      }
      if (s === ">" && tag) {
        if (tag === "close") elements.pop();
        else if (tokens.at(-1) !== "/" && lastClosingTag >= lexer.lastIndex)
          elements.push(braces);
        jsxText = elements.at(-1) === braces;
        tag = "";
      }
    }
    if (s.length > 1 && /^(?:\/|["'])/.test(s))
      spans.push([m.index, m.index + s.length]);
    if (/^\/[*/]/.test(s)) continue;
    if (
      !java &&
      (s === "`" ||
        (s === "/" && startsRegex(tokens.at(-1), source[lexer.lastIndex])))
    ) {
      const stop =
        s === "`" ? templateEnd(source, m.index) : regexEnd(source, m.index);
      if (stop < 0) return;
      spans.push([m.index, stop]);
      tokens.push("#");
      lexer.lastIndex = stop;
      continue;
    }
    if (header && ident.test(s)) offsets.set(tokens.length, m.index);
    if (header) {
      if (s === ";") inImport = false;
      else if (s === "import" || s === "package") inImport = true;
      else if (!inImport) {
        header = false;
        headerEnd = m.index;
      } else if (!java && /^["']/.test(s)) inImport = false;
    }
    if (/^["']/.test(s)) {
      if (
        s.length < 2 ||
        !s.endsWith(s[0]) ||
        (s.startsWith('"""') && !s.endsWith('"""'))
      )
        return;
      tokens.push(
        tokens.at(-1) === "from" && /^['"](?:\.\.?|@|~)\/[\w./-]+['"]$/.test(s)
          ? s
          : "#",
      );
    } else tokens.push(s);
    if (tokens.length > 40000) return;
  }
  return {
    tokens,
    spans,
    offsets,
    headerEnd: header ? source.length : headerEnd,
  };
}
function end(a, i) {
  const close = { "(": ")", "[": "]", "{": "}", "<": ">" }[a[i]];
  let n = 1;
  while (++i < a.length) {
    if (a[i] === close && !--n) return i;
    if (a[i] === { ")": "(", "]": "[", "}": "{", ">": "<" }[close]) n++;
  }
  throw Error("Incomplete declaration");
}
function imports(tokens, java, packageOnly = false, offsets) {
  const refs = [],
    stars = [];
  let pkg = "",
    i = 0;
  if (java && tokens[0] === "package") {
    i = tokens.indexOf(";") + 1;
    if (!i) return;
    pkg = tokens.slice(1, i - 1).join("");
    if (!/^[\w$]+(?:\.[\w$]+)*$/.test(pkg)) return;
  }
  if (packageOnly) return { pkg };
  while (tokens[i] === "import") {
    let j = ++i;
    while (j < tokens.length && ![";", "from"].includes(tokens[j])) j++;
    if (java) {
      const stat = tokens[i] === "static";
      const parts = tokens
        .slice(i + Number(stat), j)
        .join("")
        .split(".");
      const member = stat ? parts.pop() : undefined;
      const name = parts.pop();
      if (member && member !== "*" && !ident.test(member)) return;
      if (parts.every((x) => ident.test(x))) {
        if (name === "*") stars.push(parts.join("."));
        else if (ident.test(name))
          refs.push({ name, pkg: parts.join("."), member });
      }
      i = j + 1;
    } else {
      if (tokens[j] === "from" && /^['"](?:\.|[@~]\/)/.test(tokens[j + 1])) {
        const path = tokens[j + 1].slice(1, -1);
        if (tokens[i] === "type") i++;
        if (ident.test(tokens[i]))
          refs.push({
            path,
            name: tokens[i],
            exported: "default",
            offset: offsets?.get(i),
          });
        for (let k = i; k < j; k++) {
          if (tokens[k] !== "{") continue;
          let binding = k + 1;
          for (const item of tokens
            .slice(k + 1, j - 1)
            .join(" ")
            .split(",")) {
            const m = item
              .trim()
              .match(/^(?:type )?([\w$]+)(?: as ([\w$]+))?$/);
            if (m)
              refs.push({
                path,
                exported: m[1],
                name: m[2] || m[1],
                offset: offsets?.get(
                  binding + Number(tokens[binding] === "type"),
                ),
              });
            while (binding < j && tokens[binding] !== ",") binding++;
            binding++;
          }
        }
      }
      i = j + (tokens[j] === "from" ? 2 : 1);
      if (tokens[i] === ";") i++;
    }
  }
  if (stars.length > 12) return;
  const used = new Set(tokens.slice(i));
  if (java) {
    const known = new Set(refs.map((r) => r.name));
    for (const name of used) {
      if (!/^[A-Z][\w$]*$/.test(name) || known.has(name)) continue;
      for (const p of [pkg, ...stars])
        refs.push({ name, pkg: p, implicit: true });
      if (refs.length > 64) return;
    }
  }
  return { pkg, refs: refs.filter((r) => used.has(r.name) || r.member) };
}
function format(a) {
  return a
    .join(" ")
    .replace(/\s*([.<])\s*/g, "$1")
    .replace(/\s+([>,?;:\[\]])/g, "$1")
    .replace(/\s*\.\.\./g, "...");
}
function safe(a) {
  return a.every(
    (x) =>
      ident.test(x) ||
      ["[", "]", "<", ">", ",", "?", ":", "&", "|", ".", "..."].includes(x),
  );
}
function params(a) {
  const out = [];
  for (let i = 0; i < a.length; ) {
    const arg = [];
    let value = false;
    for (; i < a.length && a[i] !== ","; i++) {
      if (a[i] === "=") value = true;
      else if (["(", "{", "[", "<"].includes(a[i])) {
        const j = end(a, i);
        if (!value) arg.push(...a.slice(i, j + 1));
        i = j;
      } else if (!value && a[i] !== "final") arg.push(a[i]);
    }
    if (!arg.length || !safe(arg)) return;
    out.push(format(arg));
    i++;
  }
  return out.join(", ");
}
function signature(h, java, local, alias) {
  if (
    !h.length ||
    h.length > 180 ||
    h.includes("private") ||
    h.includes("protected")
  )
    return;
  if (java && !local && !h.includes("public")) return;
  if (
    h.some((x) =>
      ["class", "enum", "record", "interface", "return", "new"].includes(x),
    )
  )
    return;
  const stat = h.includes("static") ? "static " : "";
  while (
    /^(public|static|final|abstract|native|synchronized|default|async|readonly|override|strictfp|volatile|transient)$/.test(
      h[0],
    )
  )
    h.shift();
  const at = h.indexOf("(");
  if (at < 0) {
    if (safe(h) && (java ? h.length >= 2 : h.length === 1 || h[1] === ":"))
      return stat + format(h);
    return;
  }
  const j = end(h, at),
    args = params(h.slice(at + 1, j));
  const left = h.slice(0, at),
    right = h.slice(j + 1);
  if ((!left.length && !alias) || args == null || !safe(left) || !safe(right))
    return;
  return (
    stat +
    (alias || format(left)) +
    "(" +
    args +
    ")" +
    (right[0] === ":" ? format(right) : "")
  );
}
function declarations(source, ref, local) {
  const java = !ref.path;
  const raw = scan(source, java)?.tokens;
  if (!raw || (java && imports(raw, true, true)?.pkg !== ref.pkg)) return;
  const a = [];
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] !== "@") {
      a.push(raw[i]);
      continue;
    }
    if (!java || !ident.test(raw[i + 1])) return;
    i++;
    while (raw[i + 1] === ".") i += 2;
    if (raw[i + 1] === "(") i = end(raw, i + 1);
  }
  let start = 0;
  for (let i = 0; i < a.length; i++) {
    if (a[i] === "{" || a[i] === ";") {
      if (a[i] === "{") i = end(a, i);
      start = i + 1;
      continue;
    }
    if (
      !java &&
      a[i] === "export" &&
      a[i + 1] === "const" &&
      a[i + 2] === ref.exported &&
      a[i + 3] === "="
    ) {
      const arg = i + 4 + Number(a[i + 4] === "async");
      if (a[arg] === "(") {
        const stop = end(a, arg);
        if (a[stop + 1] === "=>") {
          const fn = signature(a.slice(arg, stop + 1), false, true, ref.name);
          if (fn) return { name: ref.name, fn, members: [] };
        }
      } else if (ident.test(a[arg]) && a[arg + 1] === "=>")
        return {
          name: ref.name,
          fn: ref.name + "(" + a[arg] + ")",
          members: [],
        };
      return;
    }
    if (!java && a[i] === "export") start = i;
    if (!["class", "interface", "function"].includes(a[i])) continue;
    const header = a.slice(start, i),
      name = a[i + 1];
    if (
      !java &&
      header.some(
        (x) =>
          !["export", "default", "abstract", "async", "declare"].includes(x),
      )
    )
      continue;
    if (
      java
        ? name !== ref.name || (!local && !header.includes("public"))
        : !header.includes("export") ||
          (header.includes("default") ? "default" : name) !== ref.exported
    )
      continue;
    const b = a.indexOf("{", i);
    if (b < 0 || a.slice(i, b).includes(";")) return;
    if (a[i] === "function") {
      const fn = signature(a.slice(i + 1, b), false, true, ref.name);
      if (fn) return { name: ref.name, fn, members: [] };
      return;
    }
    const stop = end(a, b),
      members = [];
    let h = [],
      init = false;
    for (let k = b + 1; k < stop; k++) {
      const t = a[k];
      if (t === "=") {
        init = true;
        continue;
      }
      if (t === "(" || t === "[" || t === "{") {
        const j = end(a, k);
        if (t !== "{" || init) {
          if (!init) h.push(...a.slice(k, j + 1));
          k = j;
          continue;
        }
        k = j;
      } else if (t !== ";") {
        if (!init) h.push(t);
        continue;
      }
      if (t === ";" || (h.includes("(") && !h.includes("class"))) {
        if (
          java &&
          a[i] === "interface" &&
          !h.includes("(") &&
          !h.includes("static")
        )
          h.unshift("static");
        const s = signature(h, java, local || a[i] === "interface");
        if (
          s &&
          s.length <= 240 &&
          (!ref.member ||
            (s.startsWith("static ") &&
              (ref.member === "*" ||
                s.split("(")[0].split(" ").at(-1) === ref.member)))
        )
          members.push(s);
      }
      h = [];
      init = false;
      if (members.length >= 80) break;
    }
    if (members.length) return { name: ref.name, members };
    return;
  }
}
function render(symbols, fast, budget, language) {
  const maxChars =
    Number.isInteger(budget) && budget > 0 ? budget : fast ? 600 : 1200;
  let hint = "";
  const seen = new Set();
  for (const sym of symbols || []) {
    if (!sym) continue;
    const { name, members, fn, kind, comment } = sym;
    if (seen.size >= 6 || seen.has(name) || !ident.test(name)) continue;
    const prefix = comment || (language === "python" ? "#" : "//");
    const isPy = prefix === "#";
    let line = fn
      ? isPy
        ? prefix + " " + (kind || "def") + " " + fn
        : prefix + " " + (kind || "function") + " " + fn + (kind ? "" : ";")
      : "";
    const list = [];
    for (const member of new Set(members || [])) {
      const next = isPy
        ? prefix + " " + (kind || "class") + " " + name + ": " + [...list, member].join("; ")
        : prefix + " " + (kind || "class") + " " + name + " { " + [...list, member].join("; ") + "; }";
      if (next.length + hint.length + 1 > maxChars) continue;
      line = next;
      list.push(member);
      if (list.length === 8) break;
    }
    if (
      line &&
      !/[\r\n]/.test(line) &&
      hint.length + line.length + 1 <= maxChars
    ) {
      hint += line + "\n";
      seen.add(name);
    }
  }
  return hint;
}
module.exports = { scan, imports, declarations, render };
