"use strict";
/**
 * Deterministic offline replay benchmark comparing v1.6.1 baseline vs v1.7.0
 * smart + adaptive strategies on fixed inputs and typing cadence.
 * Logs only aggregate numeric metrics (never source code or keys).
 */
const http = require("node:http");
const { setTimeout: wait } = require("node:timers/promises");
const { complete } = require("../src/api");
const { applyStyle } = require("../src/styles");
const { createAdaptive } = require("../src/adaptive");

const TRACE = [
  // Burst rapid typing (simulating continuous keystrokes that cancel prior requests)
  ...Array.from({ length: 12 }, (_, i) => ({
    kind: "burst",
    language: "java",
    prefix: "ItemTransfer.send(" + "a".repeat(i + 1),
    suffix: ");",
    pauseMs: i % 3 === 2 ? 210 : 75,
    response: "target, amount);",
  })),
  // Member access
  {
    kind: "member",
    language: "java",
    prefix: "ItemTransfer.",
    suffix: "",
    pauseMs: 180,
    response: "move(source, dest);\nItemTransfer.flush();",
  },
  // Python function header pause
  {
    kind: "py-header",
    language: "python",
    prefix: "def sum_paid(orders):",
    suffix: "",
    pauseMs: 220,
    response: "    total = 0\n    for order in orders:\n        if order.paid:\n            total += order.amount\n    return total\ndef unrelated():\n    pass",
  },
  // Steady coding edits
  ...Array.from({ length: 8 }, (_, i) => ({
    kind: "steady",
    language: "javascript",
    prefix: "const v" + i + " = items.filter(x => ",
    suffix: ");",
    pauseMs: 260,
    response: "x.active);",
  })),
];

function percentile(values, q) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * q) - 1];
}

async function runProfile(name, url, cfg) {
  const adaptive = createAdaptive(cfg.controls);
  const opt = applyStyle(cfg.raw, cfg.explicit || {});
  let requests = 0,
    cancelled = 0,
    delivered = 0,
    extraChars = 0,
    prefetchIssued = 0,
    prefetchHits = 0;
  const firstChunkLatencies = [];
  let now = 10000;

  for (let i = 0; i < TRACE.length; i++) {
    const step = TRACE[i];
    now += step.pauseMs;
    adaptive.recordEdit(now);
    const debounce = cfg.useAdaptive ? adaptive.debounceMs(opt, false) : opt.delay;
    if (step.pauseMs < debounce) {
      // Skipped before issuing a network call because user kept typing
      continue;
    }
    const len = cfg.useAdaptive
      ? adaptive.resolveLength(opt, step.prefix, step.suffix, step.language, true)
      : {
          maxLines: opt.maxLines,
          maxTokens: opt.maxTokens,
          finishBlock: opt.finishBlock,
          blockBoundary: false,
          allowBlankLines: false,
          explicitMaxLines: false,
        };
    const ctrl = new AbortController();
    const start = performance.now();
    let firstMs = null;
    requests++;

    // Simulate cancellation if next edit in a burst arrives within 40ms
    const willCancel = step.kind === "burst" && step.pauseMs < 180;
    const cancelTimer = willCancel
      ? setTimeout(() => {
          cancelled++;
          adaptive.recordOutcome("cancelled");
          ctrl.abort();
        }, 20)
      : null;

    try {
      const text = await complete(
        { protocol: "chat", mode: "fim", model: "replay-mock", url },
        {
          ...opt,
          ...len,
          timeout: 3,
          stream: true,
          onPartial() {
            if (firstMs === null) firstMs = Math.round(performance.now() - start);
          },
        },
        {
          language: step.language,
          prefix: step.prefix,
          suffix: step.suffix,
          mockReply: step.response,
        },
        ctrl,
      );
      if (text) {
        delivered++;
        extraChars += text.length;
        adaptive.recordOutcome("completed");
        const totalMs = Math.round(performance.now() - start);
        adaptive.recordLatency("replay", totalMs);
        firstChunkLatencies.push(debounce + (firstMs ?? totalMs));
      }
    } catch (e) {
      if (e.name !== "AbortError") throw e;
    } finally {
      if (cancelTimer) clearTimeout(cancelTimer);
    }

    // Simulate prefetch evaluation on steady steps when prefetch is enabled
    if (cfg.raw.prefetch && step.kind === "steady") {
      if (!cfg.useAdaptive || adaptive.allowPrefetch(opt, now)) {
        prefetchIssued++;
        const hit = i % 7 === 0; // Low hit rate (~14%) to verify auto-pause
        if (hit) prefetchHits++;
        adaptive.recordPrefetch(hit, now);
      }
    }
  }

  return {
    name,
    edits: TRACE.length,
    requests,
    requestsPer100Edits: Number(((requests * 100) / TRACE.length).toFixed(1)),
    cancelRate: requests ? Number(((cancelled * 100) / requests).toFixed(1)) : 0,
    firstChunkP50Ms: percentile(firstChunkLatencies, 0.5),
    firstChunkP95Ms: percentile(firstChunkLatencies, 0.95),
    delivered,
    extraChars,
    prefetchIssued,
    prefetchHitRate: prefetchIssued
      ? Number(((prefetchHits * 100) / prefetchIssued).toFixed(1))
      : null,
  };
}

async function main() {
  let replyMap = new Map(TRACE.map((t) => [t.prefix, t.response]));
  const srv = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    const reply = replyMap.get(body.prompt) || "ok;";
    res.writeHead(200, { "content-type": "text/event-stream" });
    await wait(25);
    const mid = Math.max(1, Math.floor(reply.length / 2));
    res.write(
      "data: " + JSON.stringify({ choices: [{ text: reply.slice(0, mid) }] }) + "\n\n",
    );
    await wait(15);
    res.end(
      "data: " + JSON.stringify({ choices: [{ text: reply.slice(mid) }] }) + "\n\ndata: [DONE]\n\n",
    );
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const url = "http://127.0.0.1:" + srv.address().port + "/v1/completions";
  try {
    const results = [
      await runProfile("v1.6.1 baseline", url, {
        useAdaptive: false,
        raw: { completionStyle: "smart", delay: 150, maxLines: 4, maxTokens: 96, prefetch: true },
        explicit: { delay: true, maxLines: true, maxTokens: true },
      }),
      await runProfile("v1.7.0 smart + adaptive", url, {
        useAdaptive: true,
        raw: { completionStyle: "smart", prefetch: true },
        controls: { debounce: true, length: true, contextBudget: true, prefetchBudget: true },
      }),
      await runProfile("v1.7.0 smart (debounce off)", url, {
        useAdaptive: true,
        raw: { completionStyle: "smart", prefetch: true },
        controls: { debounce: false, length: true, contextBudget: true, prefetchBudget: true },
      }),
    ];
    console.table(results);
  } finally {
    srv.closeAllConnections();
    srv.close();
  }
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
}
