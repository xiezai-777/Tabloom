// @ts-check
"use strict";
const { MAX_SOURCE, scanSpans, blankSpans } = require("./lspCommon");
const { scanPython, pythonCandidates, extractPython } = require("./lspPython");
const { scanGo, goCandidates, extractGo } = require("./lspGo");
const { scanRust, rustCandidates, extractRust } = require("./lspRust");

const LSP_LANGUAGES = new Set(["python", "go", "rust"]);

/** @param {string} languageId */
function isLspLanguage(languageId) {
  return LSP_LANGUAGES.has(languageId);
}

/** @param {string} languageId */
function extensionRegex(languageId) {
  if (languageId === "python") return /\.py$/;
  if (languageId === "go") return /\.go$/;
  if (languageId === "rust") return /\.rs$/;
  return /\.[jt]sx?$/;
}

/**
 * Scan active Python / Go / Rust document into spans, headerEnd, pkg, refs and relevance.
 * @param {string} source
 * @param {string} languageId
 */
function scanDocument(source, languageId) {
  if (
    !isLspLanguage(languageId) ||
    source.length > MAX_SOURCE ||
    /[\0\uFFFD]/.test(source)
  )
    return undefined;
  const spans = scanSpans(source, languageId);
  if (!spans) return undefined;
  const masked = blankSpans(source, spans);
  if (languageId === "python") return scanPython(source, masked, spans);
  if (languageId === "go") return scanGo(source, masked, spans);
  return scanRust(source, masked, spans);
}

/**
 * Compute deterministic local static file candidates as fallback when LSP is unavailable.
 * @param {string} file
 * @param {string} root
 * @param {string} languageId
 * @param {import("./lspCommon").LspRef} ref
 * @returns {Promise<string[]>}
 */
async function localCandidates(file, root, languageId, ref) {
  if (ref.typeProbe) return [];
  if (languageId === "python") return pythonCandidates(file, root, ref);
  if (languageId === "go") return goCandidates(file, root, ref);
  if (languageId === "rust") return rustCandidates(file, root, ref);
  return [];
}

/**
 * Extract visible declarations for Python, Go, or Rust from verified local source.
 * @param {string} source
 * @param {string} languageId
 * @param {import("./lspCommon").LspRef} ref
 * @param {{ samePackage?: boolean, expectedPkg?: string, docSymbols?: import("./symbolPaths").SafeDocumentSymbol[], targetPath?: string }} [opts]
 */
function extractDeclarations(source, languageId, ref, opts = {}) {
  if (languageId === "python")
    return extractPython(source, ref, opts.docSymbols, opts.targetPath);
  if (languageId === "go")
    return extractGo(
      source,
      ref,
      Boolean(opts.samePackage),
      opts.expectedPkg || "",
      opts.docSymbols,
    );
  if (languageId === "rust")
    return extractRust(source, ref, opts.docSymbols);
  return undefined;
}

module.exports = {
  isLspLanguage,
  extensionRegex,
  scanSpans,
  scanDocument,
  localCandidates,
  extractDeclarations,
};
