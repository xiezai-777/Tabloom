// @ts-check
"use strict";

const STYLES = Object.freeze({
  fast: Object.freeze({
    delay: 100,
    maxLines: 1,
    maxTokens: 64,
    prefix: 1400,
    suffix: 320,
    finishBlock: false,
    smartTrigger: true,
    symbolBudget: 600,
  }),
  smart: Object.freeze({
    delay: 150,
    maxLines: 4,
    maxTokens: 96,
    prefix: 4000,
    suffix: 1000,
    finishBlock: false,
    smartTrigger: true,
    symbolBudget: 1200,
  }),
  full: Object.freeze({
    delay: 180,
    maxLines: 12,
    maxTokens: 320,
    prefix: 4000,
    suffix: 1000,
    finishBlock: true,
    smartTrigger: true,
    symbolBudget: 1200,
  }),
});

const STYLE_KEYS = Object.freeze([
  "delay",
  "maxLines",
  "maxTokens",
  "prefix",
  "suffix",
  "finishBlock",
  "smartTrigger",
]);

const TUNING_KEYS = Object.freeze([
  "completionStyle",
  "delay",
  "maxLines",
  "maxTokens",
  "prefix",
  "suffix",
  "timeout",
  "stream",
  "legacyTokens",
  "adaptive",
  "adaptiveControls",
  "incremental",
  "smartTrigger",
  "style",
  "completeComments",
  "commentCode",
  "prefetch",
  "candidates",
  "finishBlock",
  "commentLines",
  "commentTokens",
  "systemPrompt",
]);

// Security and billing-sensitive controls must never be expanded by checked-in
// repository settings.
const AUTH_KEYS = Object.freeze([
  "symbolContext",
  "crossFile",
  "diagnostics",
  "prefetch",
  "autoNext",
  "usageHistory",
]);

/**
 * @param {unknown} value
 * @returns {"fast" | "smart" | "full"}
 */
function normalizeStyle(value) {
  return value === "fast" || value === "full" ? value : "smart";
}

/**
 * Resolve effective completion options.
 * Permission checks happen before calling this. Explicit user settings always
 * override style presets, including explicit `false` and `0`.
 * @param {Record<string, any>} raw
 * @param {Record<string, boolean>} explicit
 */
function applyStyle(raw, explicit = {}) {
  const style = normalizeStyle(raw.completionStyle);
  const preset = STYLES[style];
  /** @type {Record<string, any>} */
  const result = { ...raw, completionStyle: style };
  for (const key of STYLE_KEYS) {
    if (!explicit[key]) result[key] = preset[key];
  }
  result.prefix = Math.min(result.prefix, 4000);
  result.suffix = Math.min(result.suffix, 1000);
  result.symbolBudget = preset.symbolBudget;
  result.explicit = { ...explicit };
  return result;
}

/**
 * Detect explicit user overrides that customize or constrain the active style.
 * @param {Record<string, any>} raw
 * @param {Record<string, boolean>} explicit
 * @param {{ fast?: boolean } | undefined} [profile]
 */
function detectOverrides(raw, explicit = {}, profile) {
  const style = normalizeStyle(raw.completionStyle);
  const preset = STYLES[style];
  /** @type {Array<{ key: string, value: any, preset?: any, scope: "user" | "connection", constrains: boolean }>} */
  const items = [];
  for (const key of STYLE_KEYS) {
    if (!explicit[key]) continue;
    const value = raw[key];
    const target = preset[key];
    const constrains =
      style === "full"
        ? (key === "maxLines" && value < target) ||
          (key === "maxTokens" && value < target) ||
          (key === "finishBlock" && value === false)
        : style === "fast"
          ? (key === "delay" && value > target) ||
            (key === "maxLines" && value > target) ||
            (key === "maxTokens" && value > target)
          : value !== target;
    items.push({
      key,
      value,
      preset: target,
      scope: "user",
      constrains,
    });
  }
  if (profile?.fast && style !== "fast") {
    items.push({
      key: "connection.fast",
      value: true,
      preset: false,
      scope: "connection",
      constrains: true,
    });
  }
  return items;
}

/**
 * List explicit user tuning overrides that "Restore Smart Defaults" will clear.
 * Connections, keys, excludedLanguages, project authorizations and privacy
 * choices are never included.
 * @param {(key: string) => { globalValue?: any, defaultValue?: any } | undefined} inspect
 */
function buildResetPreview(inspect) {
  /** @type {Array<{ key: string, value: any, scope: "user" }>} */
  const items = [];
  for (const key of TUNING_KEYS) {
    const meta = inspect(key);
    if (!meta || meta.globalValue === undefined) continue;
    if (key === "completionStyle" && meta.globalValue === "smart") continue;
    items.push({ key, value: meta.globalValue, scope: "user" });
  }
  return {
    items,
    preserved: [
      "connections",
      "excludedLanguages",
      "projectAuth",
      "privacy",
    ],
  };
}

module.exports = {
  STYLES,
  STYLE_KEYS,
  TUNING_KEYS,
  AUTH_KEYS,
  normalizeStyle,
  applyStyle,
  detectOverrides,
  buildResetPreview,
};
