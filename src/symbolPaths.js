// @ts-check
"use strict";
const path = require("node:path");

const ident = /^[A-Za-z_][\w]*$/;
const MAX_SYMBOL_DEPTH = 3;
const MAX_SYMBOL_NODES = 256;

/** @param {string} root @param {string} file @param {typeof path.posix} [platform] */
function allowed(root, file, platform = path) {
  const rel = platform.relative(root, file);
  return (
    !!rel &&
    !platform.isAbsolute(rel) &&
    !rel
      .split(platform.sep)
      .some((x) =>
        /^(?:\.|node_modules$|vendor$|target$|build$|out$|dist$|coverage$|generated|bin$|deps$|__pycache__$|venv$|virtualenv$|site-packages$|dist-packages$|(?:secrets?|credentials|id_rsa|id_ed25519|private[-_]?key)(?:[._-]|$))|(?:\.min|\.generated)\.|\.egg-info$/i.test(
          x,
        ),
      )
  );
}
/** @param {string} a @param {string} b @param {typeof path.posix} [platform] */
function samePath(a, b, platform = path) {
  return platform.relative(a, b) === "";
}

/**
 * Ask for locations only. Provider text and hover markdown are never serialized.
 * @param {typeof import("vscode")} v
 * @param {string} command
 * @param {import("vscode").TextDocument} doc
 * @param {number} offset
 * @param {RegExp} [extRe]
 * @returns {Promise<string | undefined>}
 */
async function locationProvider(v, command, doc, offset, extRe = /\.[jt]sx?$/) {
  if (!v.commands?.executeCommand || !Number.isInteger(offset)) return;
  let timer;
  try {
    const result = await Promise.race([
      v.commands.executeCommand(command, doc.uri, doc.positionAt(offset)),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(undefined), 250);
      }),
    ]);
    if (!Array.isArray(result) || !result.length) return;
    const targets = new Set();
    for (const location of result) {
      const u = location.targetUri || location.uri;
      if (
        u?.scheme !== "file" ||
        u.authority ||
        u.query ||
        u.fragment ||
        !u.fsPath ||
        !extRe.test(u.fsPath) ||
        samePath(u.fsPath, doc.uri.fsPath)
      )
        return;
      targets.add(u.fsPath);
    }
    if (targets.size === 1) return targets.values().next().value;
  } catch {
    // Missing or still starting language servers should not block local lookup.
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Ask for definition file path only. Provider text and hover markdown are never serialized.
 * @param {typeof import("vscode")} v
 * @param {import("vscode").TextDocument} doc
 * @param {number} offset
 * @param {RegExp} [extRe]
 * @returns {Promise<string | undefined>}
 */
function definition(v, doc, offset, extRe = /\.[jt]sx?$/) {
  return locationProvider(
    v,
    "vscode.executeDefinitionProvider",
    doc,
    offset,
    extRe,
  );
}

/**
 * Ask for type definition file path only. Provider text and hover markdown are never serialized.
 * @param {typeof import("vscode")} v
 * @param {import("vscode").TextDocument} doc
 * @param {number} offset
 * @param {RegExp} [extRe]
 * @returns {Promise<string | undefined>}
 */
function typeDefinition(v, doc, offset, extRe) {
  return locationProvider(
    v,
    "vscode.executeTypeDefinitionProvider",
    doc,
    offset,
    extRe,
  );
}

/**
 * @typedef {{
 *   name: string,
 *   owner?: string,
 *   isImpl?: boolean,
 *   kind: number,
 *   startLine: number,
 *   endLine: number,
 *   children: SafeDocumentSymbol[]
 * }} SafeDocumentSymbol
 */

/**
 * Parse a provider symbol name into validated identifier parts only.
 * Never returns arbitrary unvalidated provider text.
 * @param {string} rawName
 * @returns {{ name: string, owner?: string, isImpl?: boolean } | undefined}
 */
function parseSymbolName(rawName) {
  const s = rawName.trim();
  const goMethod = s.match(/^\(\s*\*?\s*([A-Za-z_]\w*)\s*\)\.([A-Za-z_]\w*)$/);
  if (goMethod) return { owner: goMethod[1], name: goMethod[2] };
  const rustImpl = s.match(
    /^impl(?:<[^<>]{1,60}>)?\s+(?:[A-Za-z_]\w*(?:::[A-Za-z_]\w*)*(?:<[^<>]{1,60}>)?\s+for\s+)?([A-Za-z_]\w*)(?:<[^<>]{1,60}>)?$/,
  );
  if (rustImpl) return { name: rustImpl[1], isImpl: true };
  const baseName = s.replace(/\(.*\)$/, "").trim();
  if (ident.test(baseName)) return { name: baseName };
  return undefined;
}

/**
 * Sanitize VS Code DocumentSymbol/SymbolInformation into verified coordinates only.
 * Explicitly drops detail/documentation/container strings from language servers.
 * @param {any} raw
 * @param {number} depth
 * @param {{ count: number }} budget
 * @returns {SafeDocumentSymbol[]}
 */
function sanitizeSymbols(raw, depth, budget) {
  if (!Array.isArray(raw) || depth > MAX_SYMBOL_DEPTH) return [];
  /** @type {SafeDocumentSymbol[]} */
  const out = [];
  for (const item of raw) {
    if (budget.count >= MAX_SYMBOL_NODES) break;
    if (!item || typeof item.name !== "string") continue;
    const parsed = parseSymbolName(item.name);
    if (!parsed) continue;
    const r = item.range || item.location?.range;
    const startLine = r?.start?.line;
    const endLine = r?.end?.line;
    if (
      !Number.isInteger(startLine) ||
      !Number.isInteger(endLine) ||
      startLine < 0 ||
      endLine < startLine
    )
      continue;
    budget.count++;
    out.push({
      ...parsed,
      kind: Number.isInteger(item.kind) ? item.kind : -1,
      startLine,
      endLine,
      children: sanitizeSymbols(item.children, depth + 1, budget),
    });
  }
  return out;
}

/**
 * Ask VS Code's document symbol provider for symbol structure and line ranges only.
 * Must only be called on URIs already verified to be inside the authorized workspace folder.
 * @param {typeof import("vscode")} v
 * @param {import("vscode").Uri} uri
 * @returns {Promise<SafeDocumentSymbol[] | undefined>}
 */
async function documentSymbols(v, uri) {
  if (!v.commands?.executeCommand || uri?.scheme !== "file" || uri.authority)
    return;
  let timer;
  try {
    const result = await Promise.race([
      v.commands.executeCommand("vscode.executeDocumentSymbolProvider", uri),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(undefined), 250);
      }),
    ]);
    const list = sanitizeSymbols(result, 0, { count: 0 });
    return list.length ? list : undefined;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  allowed,
  samePath,
  definition,
  typeDefinition,
  documentSymbols,
};
