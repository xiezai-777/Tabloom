"use strict";
const { tr } = require("./locale");
const {
  AUTH_KEYS,
  TUNING_KEYS,
  applyStyle,
  detectOverrides,
  buildResetPreview,
} = require("./styles");

const LEGACY_STATE_KEYS = [
  "paused",
  "copilotControl.v1",
  "adaptive-v1",
  "tabloom.aggregate.v1",
  "symbols.remindAfter",
  "symbols.dismissed",
];

const SETTING_KEYS = [
  "completionStyle",
  "prefix",
  "suffix",
  "delay",
  "maxLines",
  "maxTokens",
  "stream",
  "timeout",
  "excludedLanguages",
  "auto",
  "autoNext",
  "nextPolicy",
  "prices",
  "crossFile",
  "symbolContext",
  "style",
  "commentCode",
  "completeComments",
  "diagnostics",
  "finishBlock",
  "usageHistory",
  "systemPrompt",
  "visualEffects",
];

function equalValue(a, b) {
  if (a === b) return true;
  if (a && b && typeof a === "object" && typeof b === "object")
    return JSON.stringify(a) === JSON.stringify(b);
  return false;
}

function nativeCompletionHost(env) {
  for (const name of [env?.appName, env?.uriScheme]) {
    if (/^(cursor|windsurf)\b/i.test(name || "")) return true;
  }
  return false;
}

function settings(v, ws, globalState) {
  const manualByDefault = nativeCompletionHost(v.env);
  const config = () => ws.getConfiguration("tabloom");
  const props = () =>
    require("../package.json").contributes.configuration.properties;

  function legacyAutoNextOff() {
    return globalState?.get?.("tabloom.legacyAutoNext") === true;
  }

  function readState() {
    const c = config();
    const manifestProps = props();
    /** @type {Record<string, any>} */
    const raw = {};
    /** @type {Record<string, boolean>} */
    const explicit = {};
    const hasInspect = typeof c.inspect === "function";

    for (const k of SETTING_KEYS) {
      const prop = manifestProps["tabloom." + k];
      const fallback = prop?.default;
      const meta = hasInspect ? c.inspect(k) : undefined;
      if (meta) {
        explicit[k] = meta.globalValue !== undefined;
        if (AUTH_KEYS.includes(k)) {
          // Ignore any repository-supplied value even on hosts that surface it.
          raw[k] =
            meta.globalValue !== undefined
              ? meta.globalValue === true
              : k === "autoNext" && legacyAutoNextOff()
                ? false
                : fallback === true;
        } else if (k === "excludedLanguages") {
          raw[k] = Array.isArray(meta.globalValue)
            ? [...meta.globalValue]
            : Array.isArray(meta.defaultValue)
              ? [...meta.defaultValue]
              : Array.isArray(fallback)
                ? [...fallback]
                : ["plaintext", "log"];
        } else {
          raw[k] =
            meta.globalValue !== undefined
              ? meta.globalValue
              : meta.defaultValue !== undefined
                ? meta.defaultValue
                : fallback;
        }
      } else {
        const value = c.get(k);
        raw[k] = value === undefined ? fallback : value;
        explicit[k] =
          value !== undefined && fallback !== undefined
            ? !equalValue(value, fallback)
            : false;
        if (k === "autoNext" && !explicit[k] && legacyAutoNextOff()) {
          raw[k] = false;
        }
      }
    }
    // These editors ship their own Tab suggestions. Never change their settings.
    if (manualByDefault) {
      if (!explicit.auto) raw.auto = false;
      if (!explicit.autoNext) raw.autoNext = false;
    }
    raw.prefix = Math.min(raw.prefix ?? 4000, 4000);
    raw.suffix = Math.min(raw.suffix ?? 1000, 1000);
    if (!Array.isArray(raw.excludedLanguages))
      raw.excludedLanguages = ["plaintext", "log"];
    return { raw, explicit };
  }

  function options() {
    const { raw, explicit } = readState();
    return applyStyle(raw, explicit);
  }

  function overrides(profile) {
    const { raw, explicit } = readState();
    return detectOverrides(raw, explicit, profile);
  }

  function resetPreview() {
    const c = config();
    if (typeof c.inspect !== "function") {
      return {
        items: [],
        preserved: ["connections", "excludedLanguages", "projectAuth", "privacy"],
      };
    }
    return buildResetPreview((k) => c.inspect(k));
  }

  async function resetDefaults() {
    const preview = resetPreview();
    const c = config();
    for (const item of preview.items) {
      await c.update(item.key, undefined, v.ConfigurationTarget.Global);
    }
    return preview.items;
  }

  async function migrateUpgrade(hasStoredConnections = false) {
    if (!globalState?.get || !globalState?.update) {
      return { migrated: false, installKind: "fresh" };
    }
    if (globalState.get("tabloom.schemaVersion") === "1.7.0") {
      return {
        migrated: false,
        installKind: globalState.get("tabloom.installKind") || "fresh",
      };
    }
    const c = config();
    const storedKeys =
      typeof globalState.keys === "function" ? globalState.keys() : [];
    const hasLegacyState = storedKeys.some((k) => LEGACY_STATE_KEYS.includes(k));
    const hasExplicitSetting =
      typeof c.inspect === "function" &&
      SETTING_KEYS.some(
        (k) =>
          k !== "autoNext" &&
          k !== "completionStyle" &&
          c.inspect(k)?.globalValue !== undefined,
      );
    const upgraded = Boolean(
      hasStoredConnections || hasLegacyState || hasExplicitSetting,
    );
    if (upgraded) {
      const autoNextMeta =
        typeof c.inspect === "function" ? c.inspect("autoNext") : undefined;
      if (!autoNextMeta || autoNextMeta.globalValue === undefined) {
        let written = false;
        if (typeof c.update === "function" && v.ConfigurationTarget?.Global != null) {
          try {
            await c.update("autoNext", false, v.ConfigurationTarget.Global);
            written = true;
          } catch {
            written = false;
          }
        }
        if (!written) await globalState.update("tabloom.legacyAutoNext", true);
      }
      await globalState.update("tabloom.installKind", "upgrade");
    } else {
      await globalState.update("tabloom.installKind", "fresh");
    }
    await globalState.update("tabloom.schemaVersion", "1.7.0");
    return { migrated: upgraded, installKind: upgraded ? "upgrade" : "fresh" };
  }

  function excluded(doc, opt) {
    if (
      opt.excludedLanguages.includes(doc.languageId) ||
      doc.uri?.scheme === "vscode-userdata"
    )
      return true;
    return [doc.fileName, doc.uri?.path].some((value) => {
      const path = (value || "").replace(/\\/g, "/").replace(/\/{2,}/g, "/");
      return (
        /(?:^|\/)(?:\.env[^/]*|\.npmrc|\.netrc|credentials\.json|id_rsa[^/]*|id_(?:ed25519|ecdsa|dsa)|[^/]*\.(?:pem|p12|pfx|key)|\.git\/config|\.aws\/credentials|\.ssh\/.*)$/i.test(
          path,
        ) ||
        /(?:^|\/)(?:User\/(?:profiles\/[^/]+\/)?|Machine\/|\.vscode\/)settings\.json$/i.test(
          path,
        ) ||
        /^settings\.json$/i.test(path)
      );
    });
  }

  async function prefs(values) {
    const manifestProps = props();
    /** @type {Array<[string, any]>} */
    const normalized = [];
    for (const [k, rawValue] of Object.entries(values)) {
      const prop = manifestProps["tabloom." + k];
      if (!prop) throw Error(tr("不支持此设置"));
      if (rawValue === undefined && TUNING_KEYS.includes(k)) {
        normalized.push([k, undefined]);
        continue;
      }
      let value = rawValue;
      if (k === "systemPrompt" && typeof value === "string" && value.length > 4000)
        throw Error(tr("提示词最多 4000 字符"));
      if (prop.type === "array") {
        if (!Array.isArray(value) || value.length > 100)
          throw Error(tr("请检查设置 ") + k);
        value = Array.from(
          new Set(
            value
              .map((item) => (typeof item === "string" ? item.trim() : ""))
              .filter(Boolean),
          ),
        );
        if (value.some((item) => item.length > 64 || /[\r\n]/.test(item)))
          throw Error(tr("请检查设置 ") + k);
      } else if (prop.type === "object") {
        if (!value || typeof value !== "object" || Array.isArray(value))
          throw Error(tr("请检查设置 ") + k);
      } else if (prop.type === "integer") {
        if (
          !Number.isInteger(value) ||
          value < prop.minimum ||
          value > prop.maximum
        )
          throw Error(tr("请检查设置 ") + k);
      } else if (
        !["boolean", "string"].includes(prop.type) ||
        typeof value !== prop.type ||
        (prop.enum && !prop.enum.includes(value))
      ) {
        throw Error(tr("请检查设置 ") + k);
      }
      normalized.push([k, value]);
    }
    const c = config();
    const write = async (k, value) => {
      try {
        await c.update(k, value, v.ConfigurationTarget.Global);
      } catch (e) {
        if (/registered configuration|没有注册配置/i.test(e?.message || "")) {
          throw Error(
            tr("配置尚未刷新，请执行「开发人员: 重新加载窗口」后重试"),
          );
        }
        throw e;
      }
    };
    for (const [k, value] of normalized) {
      const current =
        typeof c.inspect === "function" ? c.inspect(k)?.globalValue : c.get(k);
      if (value === undefined) {
        if (current !== undefined) await write(k, undefined);
        continue;
      }
      if (k === "completionStyle" && value === "smart") {
        if (current !== undefined && current !== "smart")
          await write(k, undefined);
        continue;
      }
      if (!equalValue(current, value)) {
        await write(k, value);
      }
      if (k === "autoNext" && legacyAutoNextOff()) {
        await globalState?.update?.("tabloom.legacyAutoNext", false);
      }
    }
  }

  return {
    prefs,
    options,
    config,
    excluded,
    overrides,
    resetPreview,
    resetDefaults,
    migrateUpgrade,
  };
}

module.exports = { settings, SETTING_KEYS, nativeCompletionHost };
