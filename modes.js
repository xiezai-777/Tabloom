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
module.exports = { addressMode, modeOf, isFim };
