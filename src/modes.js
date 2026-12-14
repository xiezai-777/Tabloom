"use strict";

// Older connections used mode for URL expansion and fim only for Ollama.
function addressMode(p) {
  return (
    p.addressMode ||
    (["base", "exact"].includes(p.mode) ? p.mode : p.base ? "base" : "exact")
  );
}
function modeOf(p) {
  if (!["chat", "ollama"].includes(p.protocol)) return "chat";
  if (p.mode === "fim" || p.mode === "chat") return p.mode;
  return p.fim ? "fim" : "chat";
}
function isFim(p, ctx = {}) {
  return ctx.task !== "next-edit" && modeOf(p) === "fim";
}
const deepSeekOrigin = "https://api.deepseek.com";
// Only canonical API URLs qualify. A model name or a proxy host is not enough.
function deepSeekFimUrl(p, ctx = {}) {
  if (p.protocol !== "chat" || !isFim(p) || p.fim === "prefix") return;
  const url = p.url?.replace(/\/+$/, "");
  if (
    url !== deepSeekOrigin + "/beta/completions" &&
    url !== deepSeekOrigin + "/v1/completions"
  )
    return;
  if (ctx.task === "next-edit") return deepSeekOrigin + "/v1/chat/completions";
  if (addressMode(p) !== "exact") return deepSeekOrigin + "/beta/completions";
}
module.exports = { addressMode, modeOf, isFim, deepSeekOrigin, deepSeekFimUrl };
