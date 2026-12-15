"use strict";
const { createHash } = require("node:crypto");
const key = "tabloom.aggregate.v1";
const hash = (value) =>
  createHash("sha256").update(String(value)).digest("hex").slice(0, 24);
function day(offset = 0) {
  const d = new Date();
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate() + offset);
}
function history(store) {
  let enabled = false,
    rows = [],
    timer,
    expiry,
    dirty = false,
    generation = 0;
  function flush() {
    clearTimeout(timer);
    timer = undefined;
    if (!dirty) return;
    dirty = false;
    return Promise.resolve(
      store.update(key, rows.length ? structuredClone(rows) : undefined),
    ).catch(() => {
      dirty = true;
    });
  }
  function prune() {
    const oldest = day(-6),
      today = day();
    const keep = rows.filter((row) => row.day >= oldest && row.day <= today);
    if (keep.length !== rows.length) {
      rows = keep;
      dirty = true;
      void flush();
    }
  }
  function clear(id) {
    generation++;
    rows = id ? rows.filter((row) => row.connection !== hash(id)) : [];
    dirty = true;
    return flush();
  }
  function configure(on) {
    clearInterval(expiry);
    enabled = !!on;
    const saved = store.get(key);
    if (!enabled) {
      if (saved || rows.length) return clear();
      return;
    }
    if (!dirty && Array.isArray(saved)) rows = saved;
    prune();
    expiry = setInterval(prune, 3600000);
    expiry.unref?.();
  }
  function start(p, model, scene) {
    if (!enabled) return;
    const connection = hash(p.id),
      modelId = hash(model),
      epoch = generation,
      date = day();
    return (field, amount, ms) => {
      if (!enabled || epoch !== generation || date < day(-6)) return;
      let row = rows.find(
        (r) =>
          r.connection === connection &&
          r.day === date &&
          r.model === modelId &&
          r.scene === scene,
      );
      if (!row) {
        row = {
          connection,
          day: date,
          model: modelId,
          scene,
          calls: 0,
          ready: 0,
          accepted: 0,
          chars: 0,
          bins: {},
        };
        rows.push(row);
      }
      row[field] += amount;
      if (Number.isFinite(ms)) {
        const bucket = Math.ceil(ms / 10) * 10;
        row.bins[bucket] = (row.bins[bucket] || 0) + 1;
      }
      dirty = true;
      if (!timer) timer = setTimeout(flush, 750);
    };
  }
  function summary(p) {
    if (!enabled) return [];
    prune();
    const groups = new Map();
    for (const row of rows) {
      if (row.connection !== hash(p.id)) continue;
      const id = row.model + ":" + row.scene;
      const model =
        [p.model, p.fastModel].find((x) => x && hash(x) === row.model) ||
        "#" + row.model.slice(0, 8);
      const group = groups.get(id) || {
        model,
        scene: row.scene,
        calls: 0,
        ready: 0,
        accepted: 0,
        chars: 0,
        bins: {},
      };
      groups.set(id, group);
      for (const field of ["calls", "ready", "accepted", "chars"])
        group[field] += row[field];
      for (const [ms, n] of Object.entries(row.bins))
        group.bins[ms] = (group.bins[ms] || 0) + n;
    }
    return Array.from(groups.values(), ({ bins, ...row }) => {
      const samples = Object.values(bins).reduce((a, b) => a + b, 0);
      function percentile(q) {
        let rank = Math.ceil(samples * q);
        for (const [ms, n] of Object.entries(bins))
          if ((rank -= n) <= 0) return Number(ms);
        return null;
      }
      return { ...row, samples, p50: percentile(0.5), p95: percentile(0.95) };
    });
  }
  function today(p) {
    if (!enabled || !p) return null;
    prune();
    const date = day(),
      connection = hash(p.id);
    const total = { calls: 0, ready: 0, accepted: 0, chars: 0 };
    for (const row of rows) {
      if (row.connection !== connection || row.day !== date) continue;
      for (const field of ["calls", "ready", "accepted", "chars"])
        total[field] += row[field];
    }
    return total;
  }
  return {
    configure,
    clear,
    start,
    summary,
    today,
    flush,
    dispose() {
      clearInterval(expiry);
      return flush();
    },
  };
}
module.exports = { history };
