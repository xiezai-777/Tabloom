"use strict";
const { recentCompletions } = require("./inline");
/** @typedef {{doc:object, version:number, prefix:string, suffix:string, texts:string[], time:number}} Candidate */
function completionCache(v, subscriptions, conn, excluded, run, adaptive) {
  const { window: w, workspace: ws } = v;
  let speculative, cache;
  const recent = recentCompletions();
  function stopAhead(hit = false) {
    if (!speculative) return;
    if (speculative.requested && !speculative.tracked) {
      speculative.tracked = true;
      adaptive?.recordPrefetch?.(hit);
    }
    clearTimeout(speculative.timer);
    speculative.ctrl.abort();
    speculative = undefined;
  }
  function prefetch(entry, p, opt, input) {
    if (
      !opt.prefetch ||
      !opt.auto ||
      opt.commentMode ||
      !entry.texts[0] ||
      (opt.diagnostics && input.diagnostics?.length) ||
      (adaptive && !adaptive.allowPrefetch(opt))
    )
      return;
    stopAhead(false);
    const tail = entry.texts[0].replace(
      /\n/g,
      entry.doc.eol === 2 ? "\r\n" : "\n",
    );
    const target = (speculative = {
      ...entry,
      feedback: undefined,
      ctrl: new AbortController(),
      texts: [],
      requested: false,
      tracked: false,
      offset: entry.offset + tail.length,
      prefix: (entry.prefix + tail).slice(-opt.prefix),
    });
    target.timer = setTimeout(async () => {
      if (
        target !== speculative ||
        entry.doc.isClosed ||
        excluded(entry.doc, opt) ||
        entry.doc.version !== entry.version ||
        w.activeTextEditor?.document !== entry.doc ||
        (w.activeTextEditor.selection &&
          entry.doc.offsetAt(w.activeTextEditor.selection.active) !==
            entry.offset) ||
        conn.profile !== p ||
        conn.paused ||
        !ws.isTrusted
      )
        return;
      try {
        if (
          require("./cursor").cursorKind(target.prefix, entry.language) !==
          "code"
        )
          return;
        target.requested = true;
        const result = await run(
          p,
          opt,
          { ...input, prefix: target.prefix },
          target.ctrl,
        );
        if (target === speculative && result) target.texts = [result];
      } catch {
        /* An unused speculative result should not interrupt editing. */
      }
    }, 450);
  }
  if (ws.onDidChangeTextDocument)
    subscriptions.push(
      ws.onDidChangeTextDocument(({ document }) => {
        if (speculative?.doc === document && !speculative.texts.length)
          stopAhead();
      }),
    );
  if (ws.onDidCloseTextDocument)
    subscriptions.push(
      ws.onDidCloseTextDocument((doc) => {
        recent.close(doc);
        if (cache?.doc === doc) cache = undefined;
        if (speculative?.doc === doc) stopAhead();
      }),
    );

  function clear() {
    stopAhead();
    recent.clear();
    cache = undefined;
  }
  subscriptions.push({ dispose: clear });
  return {
    recent,
    clear,
    prefetch,
    stopAhead,
    get speculative() {
      return speculative;
    },
    get cache() {
      return cache;
    },
    set cache(value) {
      cache = value;
    },
  };
}
module.exports = { completionCache };
