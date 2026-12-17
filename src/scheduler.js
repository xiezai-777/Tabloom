// @ts-check
"use strict";
const { setTimeout: sleep } = require("node:timers/promises");
const { tr } = require("./locale");
const { streamingProvider } = require("./inline");
const { isFim, deepSeekFimUrl } = require("./modes");
const { nextEditProfile } = require("./services");
const { tune } = require("./latency");
const { snippets } = require("./snippets");
const smart = require("./smart");
const { cursorKind } = require("./cursor");
const { triggers: createTriggers } = require("./trigger");

const COMMENT_LINES = 16;
const LONG_TASK_MIN_TOKENS = 512;

/**
 * @typedef {{
 *   language: string,
 *   prefix: string,
 *   suffix: string,
 *   symbols?: any[],
 *   related?: any[],
 *   style?: Record<string, any>,
 *   diagnostics?: any[],
 * }} CompletionInput
 */

/**
 * Build the model payload for a single completion request while honoring
 * FIM vs Chat context boundaries.
 * @param {any} vscode
 * @param {any} workspace
 * @param {any} doc
 * @param {any} pos
 * @param {any} profile
 * @param {Record<string, any>} opt
 * @param {string} prefix
 * @param {string} suffix
 * @param {any} snapshot
 * @param {(doc: any, opt: any) => boolean} excluded
 * @param {() => boolean} isStale
 * @returns {CompletionInput}
 */
function buildModelInput(
  vscode,
  workspace,
  doc,
  pos,
  profile,
  opt,
  prefix,
  suffix,
  snapshot,
  excluded,
  isStale,
) {
  /** @type {CompletionInput} */
  const input = { language: doc.languageId, prefix, suffix };
  if (snapshot) {
    input.symbols = snapshot.symbols;
    opt.symbolCurrent = () => !isStale();
  }
  if (!isFim(profile)) {
    if (opt.crossFile) {
      const related = snippets(
        doc,
        workspace.textDocuments,
        (uri) => workspace.getWorkspaceFolder(uri),
        (otherDoc) => excluded(otherDoc, opt),
        prefix,
        suffix,
      );
      if (related.length) input.related = related;
    }
    if (opt.style) {
      const style = smart.projectStyle(vscode, doc, (otherDoc) =>
        excluded(otherDoc, opt),
      );
      if (Object.keys(style).length) input.style = style;
    }
    if (opt.diagnostics) {
      const issues = smart.diagnostics(vscode, doc, pos);
      if (issues.length) input.diagnostics = issues;
    }
  }
  return input;
}

/**
 * Look up recent and incremental caches for the current cursor context.
 * @param {any} memory
 * @param {{
 *   doc: any,
 *   version: number,
 *   offset: number,
 *   prefix: string,
 *   suffix: string,
 *   kind: string,
 *   fast: boolean,
 *   styleKey: string,
 *   symbolKey: string | undefined,
 *   prefixBudget: number,
 * }} ctx
 */
function lookupCachedTexts(memory, ctx) {
  const key =
    ctx.styleKey +
    (ctx.symbolKey || "") +
    ctx.kind +
    memory.recent.key(ctx.doc, ctx.fast, ctx.prefix, ctx.suffix);
  const hit = memory.recent.get(key);
  if (hit) {
    memory.cache = {
      kind: ctx.kind,
      ...hit,
      styleKey: ctx.styleKey,
      symbolKey: ctx.symbolKey,
      doc: ctx.doc,
      version: ctx.version,
      offset: ctx.offset,
      prefix: ctx.prefix,
      suffix: ctx.suffix,
      fast: ctx.fast,
      language: ctx.doc.languageId,
      time: Date.now(),
    };
  }
  const activeCache =
    memory.cache?.fast === ctx.fast &&
    memory.cache.styleKey === ctx.styleKey &&
    memory.cache.kind === ctx.kind &&
    memory.cache.symbolKey === ctx.symbolKey
      ? memory.cache
      : undefined;
  const texts = smart.reuse(
    activeCache,
    ctx.doc,
    ctx.version,
    ctx.offset,
    ctx.prefix,
    ctx.suffix,
    ctx.prefixBudget,
  );
  return { key, texts };
}

function scheduler(
  vscode,
  subscriptions,
  {
    blocked,
    conn,
    usage,
    meter,
    memory,
    symbols,
    completed,
    options,
    config,
    excluded,
    run,
    effects,
    ui,
    adaptive,
  },
) {
  const { window, workspace } = vscode;
  const state = {
    /** @type {AbortController | undefined} */
    running: undefined,
  };

  function eligible(doc, auto = true) {
    if (blocked?.()) return false;
    const opt = options();
    const reason = !conn.profile
      ? tr("尚未配置连接")
      : conn.paused
        ? tr("已暂停")
        : !workspace.isTrusted
          ? tr("工作区未受信任")
          : auto && !opt.auto
            ? tr("已关闭自动补全")
            : doc.uri &&
                !["file", "untitled", "vscode-remote"].includes(doc.uri.scheme)
              ? tr("不支持此文档类型")
              : excluded(doc, opt)
                ? tr("语言或文件已排除")
                : "";
    if (reason) triggers.log(tr("跳过：") + reason);
    return !reason;
  }

  const triggers = createTriggers(
    vscode,
    subscriptions,
    eligible,
    () => (adaptive ? adaptive.debounceMs(options()) : config().get("delay")),
    () => adaptive?.recordEdit(),
  );
  triggers.blocked = blocked;

  /**
   * Extract cursor context, resolve style/adaptive budgets, and filter out
   * ineligible locations before aborting any in-flight request.
   */
  function prepareRequest(doc, pos, auto, timing) {
    let opt = { ...options(doc), interactive: true };
    if (adaptive) {
      const budget = adaptive.resolveContextBudget(opt, conn.profile?.id);
      opt.prefix = budget.prefix;
      opt.suffix = budget.suffix;
      opt.symbolBudget = budget.symbolBudget;
    }
    const offset = doc.offsetAt(pos);
    const version = doc.version;
    const prefix = doc.getText(
      new vscode.Range(doc.positionAt(Math.max(0, offset - opt.prefix)), pos),
    );
    const suffix = doc.getText(
      new vscode.Range(pos, doc.positionAt(offset + opt.suffix)),
    );
    if (!prefix.trim() && !suffix.trim()) {
      triggers.log(tr("跳过：光标附近为空"));
      return null;
    }
    const kind = cursorKind(prefix, doc.languageId);
    if (kind === "string" || (kind === "comment" && !opt.completeComments)) {
      triggers.log(
        kind === "string" ? tr("跳过：字符串内") : tr("跳过：注释补全已关闭"),
      );
      return null;
    }
    opt.commentText = kind === "comment";
    opt.commentMode =
      !opt.commentText && smart.commentAbove(prefix, doc.languageId);
    if (opt.commentMode && !opt.commentCode) {
      triggers.log(tr("跳过：注释生成代码已关闭"));
      return null;
    }
    if (opt.commentText) {
      opt.maxLines = 1;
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
    const scenario = opt.commentMode
      ? "code"
      : opt.commentText
        ? "comment"
        : auto
          ? "auto"
          : "manual";
    timing.tracker?.route?.(fast, scenario);
    return {
      opt,
      offset,
      version,
      prefix,
      suffix,
      kind,
      fast,
      styleKey,
      waitDelay,
    };
  }

  async function produce(doc, pos, ctx, controller, emit, timing) {
    const auto = timing.auto;
    // A model may intentionally abstain while typing.
    if (!eligible(doc, auto) || controller.signal.aborted) return [];
    const req = prepareRequest(doc, pos, auto, timing);
    if (!req) return [];

    const { opt, offset, version, prefix, suffix, kind, fast, styleKey } = req;
    state.running?.abort();
    const profile = conn.profile;
    state.running = controller;
    let stopWaiting;

    const indexed =
      opt.symbolContext && isFim(profile) && !opt.commentText && !opt.commentMode;
    let snapshot = indexed
      ? symbols?.snapshot(doc, prefix, offset, fast, opt.symbolBudget)
      : undefined;
    let symbolKey = snapshot?.key;
    if (indexed && snapshot) timing.guardSymbols(snapshot.current);

    const isStale = () =>
      (indexed &&
        (conn.paused ||
          !workspace.isTrusted ||
          window.activeTextEditor?.document !== doc)) ||
      (snapshot && !snapshot.current()) ||
      controller.signal.aborted ||
      doc.version !== version ||
      doc.isClosed ||
      profile !== conn.profile;

    let requested = false;
    let outcomeRecorded = false;
    const recordOutcome = (result) => {
      if (outcomeRecorded) return;
      outcomeRecorded = true;
      adaptive?.recordOutcome(result);
    };

    try {
      let { key, texts } = lookupCachedTexts(memory, {
        doc,
        version,
        offset,
        prefix,
        suffix,
        kind,
        fast,
        styleKey,
        symbolKey,
        prefixBudget: opt.prefix,
      });
      if (!texts && auto) {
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
      if (texts) meter?.hit(profile.id);
      if (!texts) {
        if (auto) {
          await sleep(
            Math.max(0, req.waitDelay - (timing.elapsed || 0)),
            undefined,
            { signal: controller.signal },
          );
        }
        if (isStale()) return [];
        ui.failure = "";
        ui.render();
        triggers.log(
          (auto ? tr("自动") : tr("手动")) + tr("请求 · ") + doc.languageId,
        );
        if (indexed && !snapshot) {
          snapshot = symbols?.snapshot(
            doc,
            prefix,
            offset,
            fast,
            opt.symbolBudget,
          );
          if (snapshot) {
            timing.guardSymbols(snapshot.current);
            symbolKey = snapshot.key;
            key =
              styleKey +
              symbolKey +
              kind +
              memory.recent.key(doc, fast, prefix, suffix);
          }
        }
        const input = buildModelInput(
          vscode,
          workspace,
          doc,
          pos,
          profile,
          opt,
          prefix,
          suffix,
          snapshot,
          excluded,
          isStale,
        );
        if (opt.commentMode) {
          opt.maxLines = COMMENT_LINES;
          opt.maxTokens = Math.max(opt.maxTokens ?? 96, LONG_TASK_MIN_TOKENS);
        }
        // Only the official FIM route has a known Chat counterpart. Keep
        // FIM context boundaries and the single-candidate request budget.
        const target =
          opt.commentMode && deepSeekFimUrl(profile)
            ? nextEditProfile(profile)
            : profile;
        stopWaiting = ui.waiting(controller.signal);
        requested = true;
        const reqStarted = Date.now();
        timing.tracker?.request();
        const result = await run(
          target,
          {
            ...opt,
            onFirst: stopWaiting,
            onPartial: opt.stream
              ? snapshot
                ? (text) => {
                    if (!isStale()) emit(text);
                  }
                : emit
              : undefined,
          },
          input,
          controller,
        );
        texts = result?.trim() ? [result] : [];
        if (isStale()) {
          if (
            controller.signal.aborted &&
            controller.signal.reason?.name !== "TimeoutError"
          ) {
            recordOutcome("cancelled");
          }
          return [];
        }
        recordOutcome("completed");
        if (!texts.length) return [];
        adaptive?.recordLatency(profile.id, Date.now() - reqStarted);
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
          symbolKey,
        };
        if (
          !opt.symbolContext &&
          isFim(profile) &&
          !opt.commentText &&
          !opt.commentMode
        ) {
          completed?.(doc);
        }
      }
      if (isStale() || !texts?.length) return [];
      ui.failure = "";
      memory.recent.put(key, { doc, texts });
      return texts.map(
        (text) =>
          new vscode.InlineCompletionItem(text, new vscode.Range(pos, pos)),
      );
    } catch (error) {
      if (
        requested &&
        controller.signal.aborted &&
        controller.signal.reason?.name !== "TimeoutError"
      ) {
        recordOutcome("cancelled");
      }
      if (!controller.signal.aborted && state.running === controller) {
        ui.failure = error.message;
      }
      return [];
    } finally {
      if (state.running === controller) {
        stopWaiting?.();
        state.running = undefined;
        ui.render();
      }
    }
  }

  const provider = streamingProvider(
    vscode,
    subscriptions,
    produce,
    triggers,
    effects,
    () => conn.profile && usage.start(conn.profile),
  );

  function clear() {
    triggers.clear();
    provider.cancel();
    state.running?.abort();
    state.running = undefined;
    memory.clear();
  }
  subscriptions.push({ dispose: clear });

  function suspend() {
    triggers.clear();
    provider.suspend();
    void vscode.commands.executeCommand("editor.action.inlineSuggest.hide");
  }

  return { provider, triggers, clear, suspend };
}

module.exports = { scheduler };
