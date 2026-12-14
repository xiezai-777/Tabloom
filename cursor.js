"use strict";

// Scan only the bounded prefix. Delimiters in quoted text and comments
// must not open a second context (e.g. https:// or an apostrophe in prose).
function cursorKind(prefix, language) {
  const hash =
    /^(python|ruby|shellscript|powershell|perl|r|yaml|julia|php|dockerfile|makefile|elixir|coffeescript)$/.test(
      language,
    );
  const dash = /^(sql|lua|haskell)$/.test(language);
  const markup = /^(html|xml|vue|svelte|markdown)$/.test(language);
  const slash =
    (!hash &&
      !dash &&
      !["html", "xml", "css", "markdown"].includes(language)) ||
    language === "php";
  let quote = "",
    end = "";
  for (let i = 0; i < prefix.length; i++) {
    const c = prefix[i];
    if (end) {
      if (prefix.startsWith(end, i)) {
        i += end.length - 1;
        end = "";
      }
    } else if (quote) {
      if (c === "\\") i++;
      else if (prefix.startsWith(quote, i)) {
        i += quote.length - 1;
        quote = "";
      } else if (c === "\n" && quote.length === 1 && quote !== "`") quote = "";
    } else if (markup && prefix.startsWith("<!--", i)) {
      end = "-->";
      i += 3;
    } else if (
      (slash || dash || language === "css") &&
      prefix.startsWith("/*", i)
    ) {
      end = "*/";
      i++;
    } else if (
      (hash && c === "#") ||
      (slash && prefix.startsWith("//", i)) ||
      (dash && prefix.startsWith("--", i))
    )
      end = "\n";
    else if (c === '"' || c === "'" || c === "`") {
      if (language === "python" && prefix.startsWith(c.repeat(3), i)) {
        quote = c.repeat(3);
        i += 2;
      } else quote = c;
    }
  }
  return end ? "comment" : quote ? "string" : "code";
}
function commentText(raw) {
  const line = raw
    .split(/[\r\n]/, 1)[0]
    .replace(/^\s*(?:\/\/|#|--|\/\*|<!--)\s?/, "")
    .trimEnd();
  if (
    !line.trim() ||
    /(?:[{};]|=>|\*\/|-->|\x60\x60\x60|^\s*(?:def|class|import|return|function|const|let|var|for|if|while|print|async)\b|\w+\s*\(|^\s*\w+\s*=)/.test(
      line,
    )
  )
    return "";
  return line;
}
module.exports = { cursorKind, commentText };
