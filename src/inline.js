// @ts-check
"use strict";
const { tr } = require("./locale");

const REFRESH_MS = 180;
const MULTILINE_REFRESH_MS = 500;

/**
 * @typedef {{
 *   tracker: any,
 *   started: number | undefined,
 *   id: number,
 *   auto: boolean,
 *   doc: any,
 *   offset: number,
 *   version: number,
 *   controller: AbortController,
 *   resolve: ((items: any) => void) | undefined,
 *   text?: string,
 *   items?: any[],
 *   done?: boolean,
 *   timer?: ReturnType<typeof setTimeout>,
 *   refreshing?: boolean,
 *   symbolCurrent?: () => boolean,
 *   presented?: any,
 *   final?: boolean,
 *   lastRefresh?: number,
 *   shownText?: string,
 * }} StreamJob
 */

/**
 * @param {any} doc
 * @param {string} text
 */
function insertedLength(doc, text) {
  return doc.eol === 2 ? text.replace(/\n/g, "\r\n").length : text.length;
}

/**
 * Filter inline completion items against the active IntelliSense selection.
 */
function filterSelectedItems(vscode, doc, pos, offset, selected, items, triggers) {
  if (!selected || !items?.length) return items;
  const { range, text } = selected;
  if (
    !range ||
    doc.offsetAt(range.end) !== offset ||
    range.start.line !== pos.line
  ) {
    return [];
  }
  const typed = doc.getText(range);
  const compatible = items
    .filter((item) => (typed + item.insertText).startsWith(text))
    .map((item) => {
      const replacement = new vscode.InlineCompletionItem(
        typed + item.insertText,
        range,
      );
      replacement.command = item.command;
      return replacement;
    });
  if (!compatible.length) triggers?.log(tr("跳过：与当前选中候选不匹配"));
  return compatible;
}

// Keep the small cursor key separate from the full context used for typing reuse.
function recentCompletions() {
  const entries = new Map();
  return {
    key(doc, fast, prefix, suffix) {
      return JSON.stringify([
        doc.uri?.toString() || doc.fileName,
        doc.languageId,
        fast,
        prefix.slice(-500),
        suffix.slice(0, 200),
      ]);
    },
    get(key) {
      const entry = entries.get(key);
      if (!entry) return;
      if (Date.now() - entry.time > 15000) {
        entries.delete(key);
        return;
      }
      entries.delete(key);
      entries.set(key, entry);
      return entry;
    },
    put(key, { doc, texts }) {
      if (!texts.length) return;
      entries.delete(key);
      entries.set(key, { doc, texts, time: Date.now() });
      if (entries.size > 50) entries.delete(entries.keys().next().value);
    },
    close(doc) {
      for (const [key, value] of entries) {
        if (value.doc === doc) entries.delete(key);
      }
    },
    clear() {
      entries.clear();
    },
  };
}

// VS Code consumes one result per provider call. Return the first usable token
// immediately, then let refresh calls read snapshots without starting another fetch.
function streamingProvider(
  vscode,
  subscriptions,
  produce,
  triggers,
  effects,
  track,
) {
  const { window, workspace, commands } = vscode;

  const state = {
    // Native accept commands can arrive after the editor retires its provider job.
    reports: new Map(),
    /** @type {StreamJob | undefined} */
    current: undefined,
    /** @type {any} */
    completed: undefined,
    /** @type {any} */
    accepted: undefined,
    /** @type {{ doc: any, version: number, offset: number } | undefined} */
    committed: undefined,
    serial: 0,
    // During hide -> trigger VS Code briefly has no native suggestion for Tab.
    /** @type {StreamJob | undefined} */
    gap: undefined,
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    releaseTimer: undefined,
    /** @type {{ doc: any, offset: number, version: number } | undefined} */
    leading: undefined,
  };

  function setLeadingTab(doc = undefined, offset = undefined) {
    if (!!state.leading !== !!doc) {
      void commands.executeCommand("setContext", "tabloom.leading", !!doc);
    }
    state.leading = doc ? { doc, offset, version: doc.version } : undefined;
  }

  function clearRefreshGap() {
    if (!state.gap) return;
    state.gap = undefined;
    clearTimeout(state.releaseTimer);
    void commands.executeCommand("setContext", "tabloom.refreshing", false);
  }

  function highlightInserted(editor, start, end) {
    if (!effects?.motion) return;
    const doc = editor.document;
    effects.flash(
      editor,
      new vscode.Range(doc.positionAt(start), doc.positionAt(end)),
    );
  }

  function markCommit(doc, offset) {
    // VS Code automatically asks again after accepting an inline suggestion.
    // Only suppress the request at this exact insertion, never the next edit.
    triggers?.clear();
    state.committed = { doc, version: doc.version, offset };
    if (
      state.current?.auto &&
      state.current.doc === doc &&
      state.current.version === doc.version &&
      state.current.offset === offset
    ) {
      cancelJob();
    }
  }

  function retireJob(job) {
    // A model can finish before VS Code applies the final trigger.
    state.completed = job.items?.length
      ? {
          id: job.id,
          doc: job.doc,
          offset: job.offset,
          version: job.version,
          text: job.items[0].insertText,
        }
      : undefined;
    state.current = undefined;
  }

  function cancelJob(job = state.current) {
    if (!job || job !== state.current) return;
    if (state.leading?.doc === job.doc) setLeadingTab();
    if (job === state.gap) clearRefreshGap();
    state.current = undefined;
    clearTimeout(job.timer);
    job.controller.abort();
    job.resolve?.([]);
  }

  function isJobValid(job) {
    const editor = window.activeTextEditor;
    return (
      state.current === job &&
      (!job.symbolCurrent || job.symbolCurrent()) &&
      !job.controller.signal.aborted &&
      !job.doc.isClosed &&
      job.doc.version === job.version &&
      (!editor ||
        (editor.document === job.doc &&
          (!editor.selection ||
            job.doc.offsetAt(editor.selection.active) === job.offset)))
    );
  }

  function scheduleRefresh(job, final = false) {
    // An in-flight trigger schedules its own follow-up with the latest snapshot.
    if (job.refreshing || (job.timer && !final)) return;
    if (job.timer) clearTimeout(job.timer);
    const nextText = job.items?.[0]?.insertText || "";
    const isMultiline =
      nextText.includes("\n") || Boolean(job.shownText?.includes("\n"));
    const minInterval = isMultiline ? MULTILINE_REFRESH_MS : REFRESH_MS;
    const delay = final
      ? 0
      : Math.max(0, minInterval - (Date.now() - (job.lastRefresh ?? 0)));
    job.timer = setTimeout(async () => {
      job.timer = undefined;
      if (!isJobValid(job) || !window.activeTextEditor) return cancelJob(job);
      const snapshot = job.items;
      const targetText = snapshot?.[0]?.insertText;
      if (!final && snapshot?.length === 1 && targetText === job.shownText) {
        return;
      }
      job.refreshing = true;
      try {
        if (window.activeTextEditor.edit && job.items.length) {
          clearTimeout(state.releaseTimer);
          if (state.gap !== job) {
            state.gap = job;
            await commands.executeCommand(
              "setContext",
              "tabloom.refreshing",
              true,
            );
          }
          if (!isJobValid(job)) return cancelJob(job);
        }
        // A trigger alone can reuse the still-visible item at the same cursor.
        await commands.executeCommand("editor.action.inlineSuggest.hide");
        if (!isJobValid(job)) return cancelJob(job);
        if (job.items.length) {
          await commands.executeCommand("editor.action.inlineSuggest.trigger");
        }
        if (isJobValid(job)) {
          // Stamp AFTER trigger finishes so ghost text stays visibly settled
          // for the full cooldown even when VS Code IPC is slow.
          job.lastRefresh = Date.now();
          job.shownText = job.items?.[0]?.insertText;
        }
      } catch {
        return cancelJob(job);
      } finally {
        job.refreshing = false;
      }
      if (!isJobValid(job)) return cancelJob(job);
      if (job.items !== snapshot) {
        scheduleRefresh(job, job.done);
      } else if (state.gap === job) {
        state.releaseTimer = setTimeout(() => {
          clearRefreshGap();
          if (
            state.current === job &&
            job.done &&
            !job.timer &&
            !job.refreshing
          ) {
            retireJob(job);
          }
        }, 70);
      } else if (job.done) {
        retireJob(job);
      }
    }, delay);
  }

  async function handleAcceptRefreshing() {
    const job = state.gap;
    const editor = window.activeTextEditor;
    clearRefreshGap();
    if (
      !job ||
      !editor ||
      !isJobValid(job) ||
      !job.items?.length ||
      editor.selections.length !== 1 ||
      !editor.selection.isEmpty
    ) {
      return commands.executeCommand("tab");
    }
    const item = job.presented;
    if (!item) return commands.executeCommand("tab");
    cancelJob(job);
    const inserted = await editor.edit((edit) =>
      edit.insert(job.doc.positionAt(job.offset), item.insertText),
    );
    if (!inserted || job.doc.version !== job.version + 1) return;
    const endOffset = job.offset + insertedLength(job.doc, item.insertText);
    markCommit(job.doc, endOffset);
    job.tracker?.accept(item.insertText);
    highlightInserted(editor, job.offset, endOffset);
    const feedback = item.command?.arguments?.[2];
    if (feedback) void commands.executeCommand("tabloom.accepted", feedback);
  }

  // A commit belongs to the snapshot returned to the editor, never a later chunk.
  async function handleFinishStream(id, shown, feedback) {
    if (typeof shown === "string") state.reports.get(id)?.accept(shown);
    state.reports.delete(id);
    if (feedback) void commands.executeCommand("tabloom.accepted", feedback);
    const pendingAccept = state.accepted;
    state.accepted = undefined;
    const editor = window.activeTextEditor;
    if (
      !pendingAccept ||
      pendingAccept.id !== id ||
      editor?.document !== pendingAccept.doc ||
      pendingAccept.doc.version !== pendingAccept.version ||
      pendingAccept.inserted !== shown ||
      (!pendingAccept.final && !pendingAccept.text.startsWith(shown))
    ) {
      return;
    }
    markCommit(pendingAccept.doc, pendingAccept.end);
    highlightInserted(editor, pendingAccept.start, pendingAccept.end);
  }

  function handleDocumentChange(event) {
    if (
      state.leading?.doc === event.document &&
      state.leading.version !== event.document.version
    ) {
      setLeadingTab();
    }
    if (
      state.committed?.doc === event.document &&
      state.committed.version !== event.document.version
    ) {
      state.committed = undefined;
    }
    const job = state.current || state.completed;
    if (state.accepted?.doc === event.document) state.accepted = undefined;
    if (job?.doc !== event.document || event.document.version === job.version) {
      return;
    }
    const change = event.contentChanges?.[0];
    const text = job.items ? job.items[0]?.insertText : job.text;
    if (
      text &&
      event.contentChanges?.length === 1 &&
      change.rangeOffset === job.offset &&
      !change.rangeLength
    ) {
      state.accepted = {
        id: job.id,
        doc: event.document,
        version: event.document.version,
        start: change.rangeOffset,
        inserted: change.text.replace(/\r\n/g, "\n"),
        end: change.rangeOffset + change.text.length,
        final: job.final,
        text,
      };
    }
    state.completed = undefined;
    cancelJob();
  }

  function handleDocumentClose(doc) {
    if (state.current?.doc === doc) cancelJob();
    if (state.completed?.doc === doc) state.completed = undefined;
    if (state.accepted?.doc === doc) state.accepted = undefined;
    if (state.committed?.doc === doc) state.committed = undefined;
  }

  function handleSelectionChange() {
    const editor = window.activeTextEditor;
    if (
      state.leading &&
      (editor?.document !== state.leading.doc ||
        state.leading.doc.offsetAt(editor.selection.active) !==
          state.leading.offset)
    ) {
      setLeadingTab();
    }
    if (state.current && !isJobValid(state.current)) cancelJob();
  }

  function reset() {
    state.reports.clear();
    setLeadingTab();
    state.completed = undefined;
    state.accepted = undefined;
    state.committed = undefined;
    cancelJob();
  }

  if (commands.registerCommand) {
    subscriptions.push(
      commands.registerCommand(
        "tabloom.acceptRefreshing",
        handleAcceptRefreshing,
      ),
      commands.registerCommand("tabloom.finishStream", handleFinishStream),
    );
  }

  const watch = (owner, eventName, handler) => {
    if (owner[eventName]) subscriptions.push(owner[eventName](handler));
  };
  watch(workspace, "onDidChangeTextDocument", handleDocumentChange);
  watch(workspace, "onDidCloseTextDocument", handleDocumentClose);
  watch(window, "onDidChangeActiveTextEditor", reset);
  watch(window, "onDidChangeTextEditorSelection", handleSelectionChange);
  subscriptions.push({ dispose: reset });

  function createJob(doc, offset, auto, timing, started, controller, resolve) {
    /** @type {StreamJob} */
    const job = {
      tracker: track?.(),
      started:
        auto && !timing.opened && timing.elapsed != null ? started : undefined,
      id: ++state.serial,
      auto,
      doc,
      offset,
      version: doc.version,
      controller,
      resolve,
    };
    state.current = job;
    if (job.tracker) {
      state.reports.set(job.id, job.tracker);
      if (state.reports.size > 32) {
        state.reports.delete(state.reports.keys().next().value);
      }
    }
    return job;
  }

  return {
    cancel: reset,
    suspend() {
      cancelJob();
      clearRefreshGap();
      setLeadingTab();
      state.completed = undefined;
    },
    async provideInlineCompletionItems(doc, pos, ctx, token) {
      if (token.isCancellationRequested || triggers?.blocked?.()) return [];
      const offset = doc.offsetAt(pos);
      const timing = triggers?.consume(doc) || {};
      const started = Date.now() - (timing.elapsed || 0);
      const auto =
        timing.forcing ||
        ctx.triggerKind ===
          (vscode.InlineCompletionTriggerKind?.Automatic ?? 1);
      if (auto && timing.opened && triggers.skipOpen?.(doc, pos)) return [];
      if (
        auto &&
        state.committed?.doc === doc &&
        state.committed.version === doc.version &&
        state.committed.offset === offset
      ) {
        return [];
      }
      state.committed = undefined;
      const selected = ctx.selectedCompletionInfo;

      const deliver = (job, items) => {
        if (
          token.isCancellationRequested ||
          (job.symbolCurrent && !job.symbolCurrent()) ||
          job.controller.signal.aborted ||
          doc.isClosed ||
          doc.version !== job.version
        ) {
          return [];
        }
        if (
          !selected &&
          pos.character === 0 &&
          /^[ \t]/.test(items?.[0]?.insertText)
        ) {
          setLeadingTab(doc, offset);
        } else {
          setLeadingTab();
        }
        const result = filterSelectedItems(
          vscode,
          doc,
          pos,
          offset,
          selected,
          items,
          triggers,
        );
        if (result.length) {
          job.tracker?.ready(
            job.started == null ? undefined : Date.now() - job.started,
          );
        }
        // The replacement item includes already typed text. Only its suffix
        // can be inserted at the cursor during the hide/trigger gap.
        job.presented =
          selected && result.length
            ? items.find((item) => item.command === result[0].command)
            : result[0];
        return result;
      };

      if (
        state.current?.items &&
        state.current.doc === doc &&
        state.current.offset === offset &&
        isJobValid(state.current)
      ) {
        return deliver(state.current, state.current.items);
      }

      cancelJob();
      state.completed = undefined;
      const controller = new AbortController();
      let resolve;
      const first = new Promise((done) => {
        resolve = done;
      });
      const job = createJob(
        doc,
        offset,
        auto,
        timing,
        started,
        controller,
        resolve,
      );
      const acceptCommand = (text, feedback = undefined) => ({
        command: "tabloom.finishStream",
        title: tr("接受流式补全"),
        arguments: [job.id, text, feedback],
      });
      const sub = token.onCancellationRequested(() => cancelJob(job));

      const emit = (text) => {
        if (!isJobValid(job) || job.text === text) return;
        job.text = text;
        const initial = !job.items;
        const item = new vscode.InlineCompletionItem(
          text,
          new vscode.Range(pos, pos),
        );
        item.command = acceptCommand(text);
        job.items = [item];
        if (initial) {
          job.lastRefresh = Date.now();
          job.shownText = text;
          sub.dispose();
          resolve(job.items);
        } else {
          scheduleRefresh(job);
        }
      };

      const finish = (items) => {
        sub.dispose();
        if (!isJobValid(job)) return cancelJob(job);
        if (!job.items) {
          // Cached and non-streaming results have no emit() snapshot.
          if ((effects?.motion || job.tracker) && items.length) {
            for (const item of items) {
              item.command = acceptCommand(
                item.insertText,
                item.command?.arguments?.[0],
              );
            }
            job.items = items;
            retireJob(job);
            if (state.completed) state.completed.final = true;
          } else {
            state.current = undefined;
          }
          resolve(items);
          return;
        }
        job.done = true;
        if (
          items.length !== 1 ||
          items[0].insertText !== job.text ||
          items[0].command
        ) {
          for (const item of items) {
            const feedback =
              item.command?.command === "tabloom.accepted"
                ? item.command.arguments[0]
                : undefined;
            item.command = acceptCommand(item.insertText, feedback);
          }
          job.items = items;
          scheduleRefresh(job, true);
        } else if (job.timer || job.shownText !== job.text) {
          // The last partial may already equal the final text but still be queued.
          scheduleRefresh(job, true);
        } else if (state.gap !== job && !job.refreshing) {
          retireJob(job);
        }
      };

      produce(doc, pos, ctx, controller, emit, {
        ...timing,
        auto,
        tracker: job.tracker,
        guardSymbols(check) {
          job.symbolCurrent = check;
        },
      }).then(finish, () => finish([]));

      const result = await first;
      return deliver(job, job.items || result);
    },
  };
}

module.exports = { recentCompletions, streamingProvider };
