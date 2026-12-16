"use strict";
// Counts physical model calls, independently of the editor's suggestion batches.
// Use scalar counters only. No request bodies, paths, URLs or responses in the store.
function rates(profile, prices) {
  const value =
    Object.hasOwn(prices || {}, profile.model) && prices[profile.model];
  if (
    Array.isArray(value) &&
    [2, 3].includes(value.length) &&
    value.every((n) => Number.isFinite(n) && n >= 0 && n <= 1e9)
  ) {
    return [value[0], value[1], value[2] ?? value[0]];
  }
  // CNY / million tokens, peak list prices checked 2026-12-16.
  if (profile.url?.startsWith("https://api.deepseek.com/")) {
    if (["deepseek-flash", "deepseek-v4-flash"].includes(profile.model))
      return [2, 8, 0.04];
    if (profile.model === "deepseek-v4-pro") return [9, 27, 0.3];
  }
  return null;
}

function estimatedTokens(text) {
  if (typeof text !== "string") return 0;
  return Math.ceil(Buffer.byteLength(text, "utf8") / 3);
}

function createMeter() {
  const sessions = new Map();
  function row(id) {
    if (!sessions.has(id))
      sessions.set(id, {
        inline: 0,
        next: 0,
        checks: 0,
        cache: 0,
        reported: 0,
        estimated: 0,
        incomplete: 0,
        unpriced: 0,
        empty: 0,
        input: 0,
        output: 0,
        cached: 0,
        cost: 0,
      });
    return sessions.get(id);
  }
  function begin(profile, kind, body, prices) {
    const stats = row(profile.id);
    stats[kind]++;
    const price = rates(profile, prices);
    let input,
      output,
      cached,
      closed = false;
    const fallback = estimatedTokens(body);
    return {
      observe(obj) {
        const u = obj?.usage ?? obj?.response?.usage ?? obj?.message?.usage;
        const a = u?.prompt_tokens ?? u?.input_tokens ?? obj?.prompt_eval_count;
        const b = u?.completion_tokens ?? u?.output_tokens ?? obj?.eval_count;
        const c =
          u?.prompt_cache_hit_tokens ??
          u?.prompt_tokens_details?.cached_tokens ??
          u?.input_tokens_details?.cached_tokens ??
          u?.cache_read_input_tokens;
        if (Number.isSafeInteger(a) && a >= 0) input = a;
        if (Number.isSafeInteger(b) && b >= 0) output = b;
        if (Number.isSafeInteger(c) && c >= 0) cached = c;
      },
      finish(text, complete) {
        if (closed) return;
        closed = true;
        if (!complete) {
          stats.incomplete++;
          return;
        }
        if (kind === "inline" && !text?.trim()) stats.empty++;
        if (input == null || output == null) stats.estimated++;
        else stats.reported++;
        input ??= fallback;
        output ??= estimatedTokens(text);
        // Anthropic's input_tokens excludes cache reads.
        if (profile.protocol === "messages") input += cached || 0;
        cached = Math.min(input, cached || 0);
        stats.input += input;
        stats.output += output;
        stats.cached += cached;
        if (price) {
          stats.cost +=
            ((input - cached) * price[0] +
              output * price[1] +
              cached * price[2]) /
            1e6;
        } else stats.unpriced++;
      },
    };
  }
  return {
    begin,
    hit: (id) => {
      row(id).cache++;
    },
    remove: (id) => sessions.delete(id),
    snapshot: (id) => ({ ...row(id) }),
  };
}
module.exports = { createMeter, rates };
