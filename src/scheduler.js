// @ts-check
"use strict";
const { tr } = require("./locale");
const { streamingProvider } = require("./inline");
const { isFim, deepSeekFimUrl } = require("./modes");
const { nextEditProfile } = require("./services");
const { tune } = require("./latency");
const { snippets } = require("./adapt");
const { randomUUID } = require("node:crypto");
/** @typedef {{language:string,group:string,id?:string}} Feedback */
/** @typedef {{language:string,prefix:string,suffix:string}} CompletionInput */
function scheduler(
  v,
  subscriptions,
  {
    blocked,
    conn,
    usage,
    memory,
    symbols,
    completed,
    options,
    config,
    excluded,
    run,
    effects,
    learning,
    acceptance,
    ui,
    adaptive,
  },
) {
  const { window: w, workspace: ws } = v;
  let running;
  const smart = require("./smart");
  function eligible(doc, auto = true) {
    if (blocked?.()) return false;
    const reason = !conn.profile
      ? tr("尚未配置连接")
      : conn.paused
        ? tr("已暂停")
        : !ws.isTrusted
          ? tr("工作区未受信任")
          : auto && !config().get("auto")
            ? tr("已关闭自动补全")
            : doc.uri &&
                !["file", "untitled", "vscode-remote"].includes(doc.uri.scheme)
              ? tr("不支持此文档类型")
              : excluded(doc, options())
                ? tr("语言或文件已排除")
                : "";
    if (reason) triggers.log(tr("跳过：") + reason);
    return !reason;
  }
  const triggers = require("./trigger").triggers(
    v,
    subscriptions,
    eligible,
    () => (adaptive ? adaptive.debounceMs(options()) : config().get("delay")),
    () => adaptive?.recordEdit(),
  );
  triggers.blocked = blocked;
  const provider = streamingProvider(
    v,
    subscriptions,
    async (doc, pos, ctx, controller, emit, timing) => {
      const auto = timing.auto;
      // A model may intentionally abstain while typing.
      if (!eligible(doc, auto) || controller.signal.aborted) return [];
      let opt = { ...options(doc), interactive: true };
      if (adaptive) {
        const budget = adaptive.resolveContextBudget(opt, conn.profile?.id);
        opt.prefix = budget.prefix;
        opt.suffix = budget.suffix;
        opt.symbolBudget = budget.symbolBudget;
      }
      const offset = doc.offsetAt(pos),
        version = doc.version;
      const prefix = doc.getText(
        new v.Range(doc.positionAt(Math.max(0, offset - opt.prefix)), pos),
      );
      const suffix = doc.getText(
        new v.Range(pos, doc.positionAt(offset + opt.suffix)),
      );
      if (!prefix.trim() && !suffix.trim()) {
        triggers.log(tr("跳过：光标附近为空"));
        return [];
      }
      const kind = require("./cursor").cursorKind(prefix, doc.languageId);
      if (kind === "string" || (kind === "comment" && !opt.completeComments)) {
        triggers.log(
          kind === "string" ? tr("跳过：字符串内") : tr("跳过：注释补全已关闭"),
        );
        return [];
      }
      opt.commentText = kind === "comment";
      opt.commentMode =
        !opt.commentText && smart.commentAbove(prefix, doc.languageId);
      if (opt.commentMode && !opt.commentCode) {
        triggers.log(tr("跳过：注释生成代码已关闭"));
        return [];
      }
      if (opt.commentText) {
        opt.maxLines = 1;
        opt.prefetch = false;
        opt.crossFile = false;
      }
      opt = tune(conn.profile, opt, auto);
      if (adaptive && !opt.fast) {
        Object.assign(
          opt,
          adaptive.resolveLength(opt, prefix, suffix, doc.languageId, auto),
        );
      }
      const fast = !!opt.fast;
      const styleKey =
        (opt.completionStyle || "smart") + ":" + opt.maxLines + ":";
      const waitDelay = adaptive
        ? opt.fast
          ? Math.min(opt.delay, adaptive.debounceMs(opt, !auto))
          : adaptive.debounceMs(opt, !auto)
        : opt.delay;
      timing.tracker?.route?.(
        fast,
        opt.commentMode
          ? "code"
          : opt.commentText
            ? "comment"
            : auto
              ? "auto"
              : "manual",
      );
      running?.abort();
      const p = conn.profile;
      running = controller;
      let stopWaiting;

      const indexed =
        opt.symbolContext && isFim(p) && !opt.commentText && !opt.commentMode;
      let snap = indexed
        ? symbols?.snapshot(doc, prefix, offset, fast, opt.symbolBudget)
        : undefined;
      let symbolKey = snap?.key;
      if (indexed) {
        opt.prefetch = false;
        if (snap) timing.guardSymbols(snap.current);
      }
      const stale = () =>
        (indexed &&
          (conn.paused ||
            !ws.isTrusted ||
            w.activeTextEditor?.document !== doc)) ||
        (snap && !snap.current()) ||
        controller.signal.aborted ||
        doc.version !== version ||
        doc.isClosed ||
        p !== conn.profile;
      let requested = false;
      let outcomeRecorded = false;
      const recordOutcome = (result) => {
        if (outcomeRecorded) return;
        outcomeRecorded = true;
        adaptive?.recordOutcome(result);
      };
      try {
        let key =
          styleKey +
          (symbolKey || "") +
          kind +
          memory.recent.key(doc, fast, prefix, suffix);
        const hit = memory.recent.get(key);
        if (hit)
          memory.cache = {
            kind,
            ...hit,
            styleKey,
            symbolKey,
            doc,
            version,
            offset,
            prefix,
            suffix,
            fast,
            language: doc.languageId,
            time: Date.now(),
          };
        const cached = smart.reuse(
          memory.cache?.fast === fast &&
            memory.cache.styleKey === styleKey &&
            memory.cache.kind === kind &&
            memory.cache.symbolKey === symbolKey
            ? memory.cache
            : undefined,
          doc,
          version,
          offset,
          prefix,
          suffix,
          opt.prefix,
          opt.incremental,
        );
        let texts = cached,
          feedback = cached ? memory.cache.feedback : undefined;
        const ahead = memory.speculative;
        const match =
          ahead &&
          !indexed &&
          ahead.styleKey === styleKey &&
          ahead.symbolKey === symbolKey &&
          ahead.kind === kind &&
          ahead.fast === fast &&
          ahead.doc === doc &&
          ahead.offset === offset &&
          ahead.prefix === prefix &&
          ahead.suffix === suffix &&
          ahead.language === doc.languageId &&
          Date.now() - ahead.time < 15000;
        if (!cached && !match) memory.stopAhead(false);
        if (match && ahead.texts.length) {
          texts = ahead.texts;
          feedback = undefined;
          memory.stopAhead(true);
          memory.cache = {
            kind,
            fast,
            styleKey,
            doc,
            language: doc.languageId,
            version,
            offset,
            prefix,
            suffix,
            texts,
            time: Date.now(),
          };
        }
        const count = auto || isFim(p) ? 1 : opt.candidates;
        if (!texts && auto && opt.smartTrigger && !match) {
          const reason = smart.suppression(
            prefix,
            suffix,
            opt.commentMode,
            doc.languageId,
            timing.opened,
          );
          if (reason) {
            triggers.log(tr("跳过：") + reason);
            return [];
          }
        }
        if (
          !texts ||
          (!auto && texts.length < count && !memory.cache?.expanded)
        ) {
          if (auto)
            await require("node:timers/promises").setTimeout(
              Math.max(0, waitDelay - (timing.elapsed || 0)),
              undefined,
              { signal: controller.signal },
            );
          if (stale()) return [];
          if (match && memory.speculative === ahead && ahead.texts.length) {
            texts = ahead.texts;
            memory.stopAhead(true);
            memory.cache = {
              kind,
              fast,
              styleKey,
              doc,
              language: doc.languageId,
              version,
              offset,
              prefix,
              suffix,
              texts,
              time: Date.now(),
            };
          } else {
            memory.stopAhead(false);
            ui.failure = "";
            ui.render();
            triggers.log(
              (auto ? tr("自动") : tr("手动")) + tr("请求 · ") + doc.languageId,
            );
            if (indexed && !snap) {
              snap = symbols?.snapshot(
                doc,
                prefix,
                offset,
                fast,
                opt.symbolBudget,
              );
              if (snap) {
                timing.guardSymbols(snap.current);
                symbolKey = snap.key;
                key = styleKey + symbolKey + kind + memory.recent.key(doc, fast, prefix, suffix);
              }
            }
            const input = { language: doc.languageId, prefix, suffix };
            if (snap) {
              input.symbols = snap.symbols;
              opt.symbolCurrent = () => !stale();
            }
            if (!isFim(p)) {
              if (opt.crossFile) {
                const related = snippets(
                  doc,
                  ws.textDocuments,
                  (uri) => ws.getWorkspaceFolder(uri),
                  (d) => excluded(d, opt),
                  prefix,
                  suffix,
                );
                if (related.length) input.related = related;
              }
              if (opt.style) {
                const style = smart.projectStyle(v, doc, (d) =>
                  excluded(d, opt),
                );
                if (Object.keys(style).length) input.style = style;
              }
              if (opt.diagnostics) {
                const issues = smart.diagnostics(v, doc, pos);
                if (issues.length) input.diagnostics = issues;
              }
            }
            if (opt.commentMode) {
              opt.maxLines = opt.commentLines;
              opt.maxTokens = opt.commentTokens;
            } else if (opt.adaptive && auto && opt.maxLines > 1) {
              const choice = learning.choose(doc.languageId, opt.maxLines);
              feedback = { language: doc.languageId, group: choice.group };
              opt.maxLines = choice.maxLines;
            }
            // Only the official FIM route has a known Chat counterpart. Keep
            // FIM context boundaries and the single-candidate request budget.
            const target =
              opt.commentMode && deepSeekFimUrl(p) ? nextEditProfile(p) : p;
            stopWaiting = ui.waiting(controller.signal);
            requested = true;
            const reqStarted = Date.now();
            texts = await smart.generate(
              count,
              texts || [],
              async (variant) => {
                const child = new AbortController(),
                  cancel = () => child.abort();
                controller.signal.addEventListener("abort", cancel, {
                  once: true,
                });
                try {
                  timing.tracker?.request();
                  return await run(
                    target,
                    {
                      ...opt,
                      variant,
                      onFirst: stopWaiting,
                      onPartial:
                        variant === 0 && opt.stream
                          ? snap
                            ? (text) => {
                                if (!stale()) emit(text);
                              }
                            : emit
                          : undefined,
                    },
                    input,
                    child,
                  );
                } finally {
                  controller.signal.removeEventListener("abort", cancel);
                }
              },
            );
            if (stale()) {
              if (
                controller.signal.aborted &&
                controller.signal.reason?.name !== "TimeoutError"
              )
                recordOutcome("cancelled");
              return [];
            }
            recordOutcome("completed");
            if (!texts.length) return [];
            adaptive?.recordLatency(p.id, Date.now() - reqStarted);
            memory.cache = {
              kind,
              fast,
              styleKey,
              doc,
              language: doc.languageId,
              version,
              offset,
              prefix,
              suffix,
              texts,
              feedback,
              time: Date.now(),
              symbolKey,
              expanded: !auto,
            };
            if (
              !opt.symbolContext &&
              isFim(p) &&
              !opt.commentText &&
              !opt.commentMode
            )
              completed?.(doc);
            if (auto) memory.prefetch(memory.cache, p, opt, input);
          }
        }
        if (stale() || !texts?.length) return [];
        ui.failure = "";
        if (feedback && !feedback.id) {
          feedback.id = randomUUID();
          if (acceptance.size >= 100)
            acceptance.delete(acceptance.keys().next().value);
          acceptance.set(feedback.id, feedback);
          void learning.shown(feedback.language, feedback.group);
        }
        memory.recent.put(key, {
          doc,
          texts,
          feedback,
          expanded: memory.cache?.expanded,
        });
        return texts.map((text) => {
          const item = new v.InlineCompletionItem(text, new v.Range(pos, pos));
          if (feedback)
            item.command = {
              command: "tabloom.accepted",
              title: tr("记录本地接受次数"),
              arguments: [feedback.id],
            };
          return item;
        });
      } catch (e) {
        if (
          requested &&
          controller.signal.aborted &&
          controller.signal.reason?.name !== "TimeoutError"
        )
          recordOutcome("cancelled");
        if (!controller.signal.aborted && running === controller)
          ui.failure = e.message;
        return [];
      } finally {
        if (running === controller) {
          stopWaiting?.();
          running = undefined;
          ui.render();
        }
      }
    },
    triggers,
    effects,
    () => conn.profile && usage.start(conn.profile),
  );

  function clear() {
    triggers.clear();
    provider.cancel();
    running?.abort();
    running = undefined;
    memory.clear();
  }
  subscriptions.push({ dispose: clear });
  function suspend() {
    triggers.clear();
    provider.suspend();
    memory.stopAhead();
    void v.commands.executeCommand("editor.action.inlineSuggest.hide");
  }
  return { provider, triggers, clear, suspend };
}
module.exports = { scheduler };
