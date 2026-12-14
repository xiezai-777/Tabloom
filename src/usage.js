"use strict";
// Local counters only. "Ready" means handed to the editor, not necessarily painted.
function usage() {
  const sessions = new Map();
  function get(p) {
    const key = JSON.stringify([p.id, p.model, p.fastModel, p.url, p.mode]);
    if (!sessions.has(key))
      sessions.set(key, {
        calls: 0,
        ready: 0,
        accepted: 0,
        chars: 0,
        samples: [],
      });
    return sessions.get(key);
  }
  return {
    start(p) {
      const row = get(p);
      let returned = false,
        committed = false;
      return {
        request() {
          row.calls++;
        },
        ready(ms) {
          if (returned) return;
          returned = true;
          row.ready++;
          if (Number.isFinite(ms)) {
            row.samples.push(Math.max(0, Math.round(ms)));
            if (row.samples.length > 100) row.samples.shift();
          }
        },
        accept(text) {
          if (committed || !returned) return;
          committed = true;
          row.accepted++;
          row.chars += Array.from(text).length;
        },
      };
    },
    snapshot(p) {
      const { samples, ...stats } = get(p);
      const sorted = [...samples].sort((a, b) => a - b);
      const percentile = (n) =>
        sorted[Math.ceil(n * sorted.length) - 1] ?? null;
      return { ...stats, p50: percentile(0.5), p95: percentile(0.95) };
    },
    clear() {
      sessions.clear();
    },
  };
}
module.exports = { usage };
