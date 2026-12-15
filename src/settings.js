"use strict";
const { tr } = require("./locale");
function settings(v, ws) {
  const config = () => ws.getConfiguration("tabloom");
  function options() {
    const c = config();
    const settings = Object.fromEntries(
      [
        "prefix",
        "suffix",
        "delay",
        "maxLines",
        "maxTokens",
        "stream",
        "timeout",
        "legacyTokens",
        "excludedLanguages",
        "auto",
        "autoNext",
        "adaptive",
        "crossFile",
        "symbolContext",
        "incremental",
        "smartTrigger",
        "style",
        "commentCode",
        "completeComments",
        "diagnostics",
        "prefetch",
        "candidates",
        "commentLines",
        "finishBlock",
        "usageHistory",
        "commentTokens",
        "systemPrompt",
      ].map((k) => [k, c.get(k)]),
    );
    // Ignore any repository-supplied value even on hosts that surface it.
    const grant = c.inspect?.("symbolContext");
    if (grant) settings.symbolContext = grant.globalValue === true;
    settings.prefix = Math.min(settings.prefix, 4000);
    settings.suffix = Math.min(settings.suffix, 1000);
    return settings;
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
    const props =
      require("../package.json").contributes.configuration.properties;
    for (const [k, value] of Object.entries(values)) {
      const prop = props["tabloom." + k];
      if (k === "systemPrompt" && value?.length > 4000)
        throw Error(tr("提示词最多 4000 字符"));
      if (!prop || !["integer", "boolean", "string"].includes(prop.type))
        throw Error(tr("不支持此设置"));
      if (
        prop.type === "integer"
          ? !Number.isInteger(value) ||
            value < prop.minimum ||
            value > prop.maximum
          : typeof value !== prop.type ||
            (prop.enum && !prop.enum.includes(value))
      )
        throw Error(tr("请检查设置 ") + k);
    }
    for (const [k, value] of Object.entries(values))
      if (config().get(k) !== value)
        await config().update(k, value, v.ConfigurationTarget.Global);
  }
  return { prefs, options, config, excluded };
}
module.exports = { settings };
