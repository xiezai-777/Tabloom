// @ts-check
"use strict";
const path = require("node:path");

/** @param {string} root @param {string} file @param {typeof path.posix} [platform] */
function allowed(root, file, platform = path) {
  const rel = platform.relative(root, file);
  return (
    !!rel &&
    !platform.isAbsolute(rel) &&
    !rel
      .split(platform.sep)
      .some((x) =>
        /^(?:\.|node_modules$|vendor$|target$|build$|out$|dist$|coverage$|generated|bin$|deps$|(?:secrets?|credentials|id_rsa|id_ed25519|private[-_]?key)(?:[._-]|$))|(?:\.min|\.generated)\./i.test(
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
 * @param {import("vscode").TextDocument} doc
 * @param {number} offset
 * @returns {Promise<string | undefined>}
 */
async function definition(v, doc, offset) {
  if (!v.commands?.executeCommand || !Number.isInteger(offset)) return;
  let timer;
  try {
    const result = await Promise.race([
      v.commands.executeCommand(
        "vscode.executeDefinitionProvider",
        doc.uri,
        doc.positionAt(offset),
      ),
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
        !/\.[jt]sx?$/.test(u.fsPath) ||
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
module.exports = { allowed, samePath, definition };
