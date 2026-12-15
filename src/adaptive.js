// @ts-check
"use strict";

const MIN_TIMING_SAMPLES = 8;
const MIN_LATENCY_SAMPLES = 6;
const MIN_PREFETCH_SAMPLES = 6;
const WINDOW_SIZE = 20;
const PREFETCH_COOLDOWN_MS = 10 * 60 * 1000;

const DEFAULT_CONTROLS = Object.freeze({
  debounce: true,
  length: true,
  contextBudget: true,
  prefetchBudget: true,
});

const BRACE_LANGUAGES =
  /^(?:javascript|typescript|js|ts|javascriptreact|typescriptreact|java|c|cpp|csharp|go|rust|php|kotlin|swift)$/;

/**
 * @param {number[]} values
 * @returns {number | null}
 */
function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[mid]
    : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

/**
 * Detect member access like `ItemTransfer.` or `user.get`.
 * Excludes numeric literals like `3.14` and ellipses `...`.
 * @param {string} prefix
 * @param {string} suffix
 */
function isMemberAccess(prefix, suffix = "") {
  const left = prefix.split(/\r?\n/).pop() || "";
  const right = suffix.split(/\r?\n/, 1)[0] || "";
  if (/^[\p{L}\p{N}_$]/u.test(right)) return false;
  return /(?:^|[^\p{L}\p{N}_$.])[\p{L}_$][\p{L}\p{N}_$]*\s*(?:\?\.|\.|::|->)\s*[\p{L}_$]?[\p{L}\p{N}_$]*$/u.test(
    left,
  );
}

/**
 * Detect cursor paused at the end of a function/class/block header.
 * @param {string} prefix
 * @param {string} suffix
 * @param {string} language
 */
function isBlockHeader(prefix, suffix = "", language = "") {
  const right = suffix.split(/\r?\n/, 1)[0] || "";
  if (/\S/.test(right)) return false;
  const left = prefix.split(/\r?\n/).pop() || "";
  if (!left.trim()) return false;
  if (/^(?:python|py)$/.test(language)) {
    return /^[ \t]*(?:async\s+)?(?:def|class)\b.*:\s*$/.test(left);
  }
  if (BRACE_LANGUAGES.test(language)) {
    return (
      /\{\s*$/.test(left) &&
      (/(?:\b(?:function|class|interface|struct|impl|enum|fn|func|def|constructor)\b|=>\s*\{\s*$)/.test(
        left,
      ) ||
        /\)\s*(?:(?::|throws|->)\s*[^;{}]+)?\{\s*$/.test(left))
    );
  }
  return false;
}

/**
 * @param {Record<string, any> | undefined} overrides
 */
function resolveControls(overrides) {
  return {
    debounce: overrides?.debounce !== false,
    length: overrides?.length !== false,
    contextBudget: overrides?.contextBudget !== false,
    prefetchBudget: overrides?.prefetchBudget !== false,
  };
}

function createAdaptive(initialControls = DEFAULT_CONTROLS) {
  let baseControls = resolveControls(initialControls);
  /** @type {number[]} */
  let keyIntervals = [];
  /** @type {Array<"completed" | "cancelled">} */
  let outcomes = [];
  /** @type {Map<string, number[]>} */
  const latencies = new Map();
  /** @type {boolean[]} */
  let prefetchAttempts = [];
  let prefetchPausedUntil = 0;
  let lastEditAt = 0;

  /**
   * @template T
   * @param {T[]} list
   * @param {T} item
   */
  function pushBounded(list, item) {
    list.push(item);
    if (list.length > WINDOW_SIZE) list.shift();
  }

  function controlsFor(opt) {
    if (!opt?.adaptiveControls || typeof opt.adaptiveControls !== "object")
      return baseControls;
    return {
      debounce: baseControls.debounce && opt.adaptiveControls.debounce !== false,
      length: baseControls.length && opt.adaptiveControls.length !== false,
      contextBudget:
        baseControls.contextBudget &&
        opt.adaptiveControls.contextBudget !== false,
      prefetchBudget:
        baseControls.prefetchBudget &&
        opt.adaptiveControls.prefetchBudget !== false,
    };
  }

  function recordEdit(now = Date.now()) {
    if (lastEditAt > 0) {
      const delta = now - lastEditAt;
      if (delta >= 20 && delta <= 2000) pushBounded(keyIntervals, delta);
    }
    lastEditAt = now;
  }

  /**
   * Single network timeouts are intentionally ignored so transient spikes never
   * cause debounce or style oscillation.
   * @param {"completed" | "cancelled" | "timeout"} kind
   */
  function recordOutcome(kind) {
    if (kind !== "completed" && kind !== "cancelled") return;
    pushBounded(outcomes, kind);
  }

  /**
   * @param {string} connectionId
   * @param {number} ms
   */
  function recordLatency(connectionId, ms) {
    if (!connectionId || !Number.isFinite(ms) || ms <= 0) return;
    const list = latencies.get(connectionId) || [];
    pushBounded(list, Math.round(ms));
    latencies.set(connectionId, list);
  }

  /**
   * @param {boolean} hit
   * @param {number} [now]
   */
  function recordPrefetch(hit, now = Date.now()) {
    pushBounded(prefetchAttempts, Boolean(hit));
    if (prefetchAttempts.length >= MIN_PREFETCH_SAMPLES) {
      const hits = prefetchAttempts.filter(Boolean).length;
      if (hits / prefetchAttempts.length < 0.15) {
        prefetchPausedUntil = now + PREFETCH_COOLDOWN_MS;
      }
    }
  }

  /**
   * Compute bounded automatic debounce delay.
   * Manual triggers always skip automatic debounce. Explicit user delay always wins.
   * @param {Record<string, any>} opt
   * @param {boolean} [manual]
   */
  function debounceMs(opt, manual = false) {
    if (manual) return 0;
    const base = Number.isFinite(opt?.delay) ? opt.delay : 150;
    if (opt?.explicit?.delay) return base;
    if (!controlsFor(opt).debounce) return base;
    if (
      keyIntervals.length < MIN_TIMING_SAMPLES &&
      outcomes.length < MIN_TIMING_SAMPLES
    )
      return base;
    const cancelRate = outcomes.length
      ? outcomes.filter((x) => x === "cancelled").length / outcomes.length
      : 0;
    const medInterval = median(keyIntervals);
    let delta = 0;
    if (outcomes.length >= MIN_TIMING_SAMPLES && cancelRate >= 0.65) delta = 80;
    else if (outcomes.length >= MIN_TIMING_SAMPLES && cancelRate >= 0.45)
      delta = 50;
    else if (
      keyIntervals.length >= MIN_TIMING_SAMPLES &&
      medInterval !== null &&
      medInterval < 110
    )
      delta = 35;
    else if (
      outcomes.length >= MIN_TIMING_SAMPLES &&
      cancelRate <= 0.15 &&
      keyIntervals.length >= MIN_TIMING_SAMPLES &&
      medInterval !== null &&
      medInterval >= 240
    )
      delta = -25;
    const min = Math.max(80, base - 40);
    const max = Math.min(450, base + 150);
    return Math.min(max, Math.max(min, base + delta));
  }

  /**
   * Resolve context-aware completion length while strictly honoring explicit user limits.
   * @param {Record<string, any>} opt
   * @param {string} prefix
   * @param {string} suffix
   * @param {string} language
   * @param {boolean} [auto]
   */
  function resolveLength(opt, prefix, suffix, language, auto = true) {
    const explicitMaxLines = Boolean(opt?.explicit?.maxLines);
    const explicitMaxTokens = Boolean(opt?.explicit?.maxTokens);
    const explicitFinishBlock = Boolean(opt?.explicit?.finishBlock);
    let maxLines = opt.maxLines;
    let maxTokens = opt.maxTokens;
    let finishBlock = Boolean(opt.finishBlock);
    let blockBoundary = false;
    let allowBlankLines = false;

    if (opt.commentText || opt.commentMode) {
      return {
        maxLines,
        maxTokens,
        finishBlock,
        blockBoundary,
        allowBlankLines: Boolean(opt.commentMode),
        explicitMaxLines,
      };
    }

    const style = opt.completionStyle || "smart";
    if (style === "full") {
      blockBoundary = true;
      if (!explicitFinishBlock) finishBlock = true;
      allowBlankLines = !explicitMaxLines || maxLines > 2;
      return {
        maxLines,
        maxTokens,
        finishBlock,
        blockBoundary,
        allowBlankLines,
        explicitMaxLines,
      };
    }

    if (style === "smart" && auto && controlsFor(opt).length) {
      if (isMemberAccess(prefix, suffix)) {
        if (!explicitMaxLines) maxLines = 1;
        if (!explicitMaxTokens) maxTokens = Math.min(maxTokens, 64);
      } else if (isBlockHeader(prefix, suffix, language)) {
        if (!explicitMaxLines) maxLines = Math.max(maxLines, 8);
        if (!explicitMaxTokens) maxTokens = Math.max(maxTokens, 256);
        if (!explicitFinishBlock) finishBlock = true;
        blockBoundary = true;
        allowBlankLines = !explicitMaxLines || maxLines > 2;
      }
    }

    return {
      maxLines,
      maxTokens,
      finishBlock,
      blockBoundary,
      allowBlankLines,
      explicitMaxLines,
    };
  }

  /**
   * Adjust context budget based on median recent latency.
   * Drops low-priority signatures before shrinking cursor-adjacent code.
   * @param {Record<string, any>} opt
   * @param {string | undefined} connectionId
   */
  function resolveContextBudget(opt, connectionId) {
    let prefix = Math.min(opt.prefix ?? 4000, 4000);
    let suffix = Math.min(opt.suffix ?? 1000, 1000);
    let symbolBudget =
      opt.symbolBudget ?? (opt.fast || opt.completionStyle === "fast" ? 600 : 1200);
    if (!controlsFor(opt).contextBudget || !connectionId) {
      return { prefix, suffix, symbolBudget };
    }
    const samples = latencies.get(connectionId) || [];
    if (samples.length < MIN_LATENCY_SAMPLES) {
      return { prefix, suffix, symbolBudget };
    }
    const med = median(samples);
    if (med === null) return { prefix, suffix, symbolBudget };
    if (med >= 1500) symbolBudget = Math.min(symbolBudget, 600);
    if (med >= 2500) {
      if (!opt.explicit?.prefix) prefix = Math.min(prefix, 2400);
      if (!opt.explicit?.suffix) suffix = Math.min(suffix, 500);
    }
    if (med >= 4000) {
      symbolBudget = Math.min(symbolBudget, 400);
      if (!opt.explicit?.prefix) prefix = Math.min(prefix, 1600);
      if (!opt.explicit?.suffix) suffix = Math.min(suffix, 320);
    }
    return { prefix, suffix, symbolBudget };
  }

  /**
   * Never enables prefetch unless explicitly allowed by user settings.
   * Auto-pauses when prefetch hit rate falls below threshold after enough samples.
   * @param {Record<string, any>} opt
   * @param {number} [now]
   */
  function allowPrefetch(opt, now = Date.now()) {
    if (!opt?.prefetch) return false;
    if (!controlsFor(opt).prefetchBudget) return true;
    if (prefetchPausedUntil > now) return false;
    if (prefetchPausedUntil && prefetchPausedUntil <= now) {
      prefetchPausedUntil = 0;
      prefetchAttempts = [];
    }
    return true;
  }

  function reset(connectionId) {
    if (connectionId) {
      latencies.delete(connectionId);
      return;
    }
    keyIntervals = [];
    outcomes = [];
    latencies.clear();
    prefetchAttempts = [];
    prefetchPausedUntil = 0;
    lastEditAt = 0;
  }

  function snapshot(connectionId, now = Date.now()) {
    const cancelRate = outcomes.length
      ? outcomes.filter((x) => x === "cancelled").length / outcomes.length
      : null;
    const hitRate = prefetchAttempts.length
      ? prefetchAttempts.filter(Boolean).length / prefetchAttempts.length
      : null;
    const samples = connectionId ? latencies.get(connectionId) || [] : [];
    return {
      keySamples: keyIntervals.length,
      outcomeSamples: outcomes.length,
      cancelRate,
      medianInterval: median(keyIntervals),
      latencySamples: samples.length,
      medianLatency: median(samples),
      prefetchSamples: prefetchAttempts.length,
      prefetchHitRate: hitRate,
      prefetchPaused: prefetchPausedUntil > now,
    };
  }

  return {
    recordEdit,
    recordOutcome,
    recordLatency,
    recordPrefetch,
    debounceMs,
    resolveLength,
    resolveContextBudget,
    allowPrefetch,
    reset,
    snapshot,
    setControls(next) {
      baseControls = resolveControls(next);
    },
  };
}

module.exports = {
  createAdaptive,
  isMemberAccess,
  isBlockHeader,
  median,
  DEFAULT_CONTROLS,
  MIN_TIMING_SAMPLES,
  MIN_LATENCY_SAMPLES,
  MIN_PREFETCH_SAMPLES,
};
