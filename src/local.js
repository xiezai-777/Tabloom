"use strict";
const { complete } = require("./api");
const { listModels, profileOf } = require("./services");

// Only query fixed loopback model lists on explicit user request.
async function discover(signal) {
  const ports = [11434, 1234, 8080, 8000];
  const results = await Promise.all(
    ports.map(async (port) => {
      const p = profileOf({
        protocol: port === 11434 ? "ollama" : "chat",
        mode: "chat",
        auth: "无认证",
        base: "http://127.0.0.1:" + port,
      });
      try {
        await listModels(p, signal, 2);
        return port;
      } catch {
        return null;
      }
    }),
  );
  return results.filter(Boolean);
}

async function detectFim(data, ctrl) {
  const { hostname, port, protocol } = new URL(data.base);
  if (/(-cloud|:cloud)$/i.test(data.model || "")) return false;
  if (
    !["localhost", "127.0.0.1", "[::1]"].includes(hostname) ||
    data.auth !== "无认证" ||
    protocol !== "http:" ||
    data.addressMode === "exact" ||
    !["chat", "ollama"].includes(data.protocol) ||
    !data.model?.trim()
  )
    return false;

  const formats = ["standard"];
  if (data.protocol === "chat") {
    if (/qwen.*coder/i.test(data.model)) formats.unshift("qwen");
    if (data.fimHint === "infill" || port === "8080") formats.unshift("infill");
  }
  // Identical prefixes catch servers that accept but ignore suffix.
  for (const format of formats) {
    if (ctrl.signal.aborted) break;
    try {
      const p = profileOf({ ...data, mode: "fim", fim: format });
      let matched = true;
      for (const name of ["blueRiver", "redPlanet"]) {
        const result = await complete(
          p,
          {
            timeout: 12,
            maxTokens: 10,
            maxLines: 1,
            stream: false,
            fimProbe: true,
          },
          {
            language: "javascript",
            prefix: "const ",
            suffix: " = 42;\nconsole.log(" + name + ");",
          },
          ctrl,
        );
        if (result.trim() !== name) {
          matched = false;
          break;
        }
      }
      if (matched && !ctrl.signal.aborted) return format;
    } catch {
      // An unsupported route may still have a working alternative.
    }
  }
  return false;
}

module.exports = { discover, detectFim };
