// @ts-check
"use strict";
const { tr } = require("./locale");
const REFRESH_MS = 180;
const MULTILINE_REFRESH_MS = 500;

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
    put(key, { doc, texts, feedback, expanded }) {
      if (!texts.length) return;
      entries.delete(key);
      entries.set(key, { doc, texts, feedback, expanded, time: Date.now() });
      if (entries.size > 50) entries.delete(entries.keys().next().value);
    },
    close(doc) {
      for (const [key, value] of entries)
        if (value.doc === doc) entries.delete(key);
    },
    clear() {
      entries.clear();
    },
  };
}

// VS Code consumes one result per provider call. Return the first usable token
// immediately, then let refresh calls read snapshots without starting another fetch.
function streamingProvider(
  v,
  subscriptions,
  produce,
  triggers,
  effects,
  track,
) {
  const w = v.window;
  // Native accept commands can arrive after the editor retires its provider job.
  const reports = new Map();
  let current,
    completed,
    accepted,
    committed,
    serial = 0;
  // During hide -> trigger VS Code briefly has no native suggestion for Tab.
  let gap, release, leading;
  function leadingTab(doc, offset) {
    if (!!leading !== !!doc)
      void v.commands.executeCommand("setContext", "tabloom.leading", !!doc);
    leading = doc ? { doc, offset, version: doc.version } : undefined;
  }
  function clearGap() {
    if (!gap) return;
    gap = undefined;
    clearTimeout(release);
    void v.commands.executeCommand("setContext", "tabloom.refreshing", false);
  }
  if (v.commands.registerCommand)
    subscriptions.push(
      v.commands.registerCommand("tabloom.acceptRefreshing", async () => {
        const job = gap,
          editor = w.activeTextEditor;
        clearGap();
        if (
          !job ||
          !editor ||
          !valid(job) ||
          !job.items?.length ||
          editor.selections.length !== 1 ||
          !editor.selection.isEmpty
        )
          return v.commands.executeCommand("tab");
        const item = job.presented;
        if (!item) return v.commands.executeCommand("tab");
        cancel(job);
        const inserted = await editor.edit((edit) =>
          edit.insert(job.doc.positionAt(job.offset), item.insertText),
        );
        if (!inserted || job.doc.version !== job.version + 1) return;
        markCommit(
          job.doc,
          job.offset + insertedLength(job.doc, item.insertText),
        );
        job.tracker?.accept(item.insertText);
        highlight(editor, job.offset, committed.offset);
        const feedback = item.command?.arguments?.[2];
        if (feedback)
          void v.commands.executeCommand("tabloom.accepted", feedback);
      }),
    );
  function highlight(editor, start, end) {
    if (!effects?.motion) return;
    const doc = editor.document;
    effects.flash(
      editor,
      new v.Range(doc.positionAt(start), doc.positionAt(end)),
    );
  }
  function insertedLength(doc, text) {
    return doc.eol === 2 ? text.replace(/\n/g, "\r\n").length : text.length;
  }
  function markCommit(doc, offset) {
    // VS Code automatically asks again after accepting an inline suggestion.
    // Only suppress the request at this exact insertion, never the next edit.
    triggers?.clear();
    committed = { doc, version: doc.version, offset };
    if (
      current?.auto &&
      current.doc === doc &&
      current.version === doc.version &&
      current.offset === offset
    )
      cancel();
  }
  function retire(job) {
    // A model can finish before VS Code applies the final trigger.
    completed = job.items?.length
      ? {
          id: job.id,
          doc: job.doc,
          offset: job.offset,
          version: job.version,
          text: job.items[0].insertText,
        }
      : undefined;
    current = undefined;
  }
  // A commit belongs to the snapshot returned to the editor, never a later chunk.
  if (v.commands.registerCommand)
    subscriptions.push(
      v.commands.registerCommand(
        "tabloom.finishStream",
        async (id, shown, feedback) => {
          if (typeof shown === "string") reports.get(id)?.accept(shown);
          reports.delete(id);
          if (feedback)
            void v.commands.executeCommand("tabloom.accepted", feedback);
          const a = accepted;
          accepted = undefined;
          const editor = w.activeTextEditor;
          if (
            !a ||
            a.id !== id ||
            editor?.document !== a.doc ||
            a.doc.version !== a.version ||
            a.inserted !== shown ||
            (!a.final && !a.text.startsWith(shown))
          )
            return;

          markCommit(a.doc, a.end);
          highlight(editor, a.start, a.end);
        },
      ),
    );
  function cancel(job = current) {
    if (!job || job !== current) return;
    if (leading?.doc === job.doc) leadingTab();
    if (job === gap) clearGap();
    current = undefined;
    clearTimeout(job.timer);
    job.controller.abort();
    job.resolve([]);
  }
  function valid(job) {
    const editor = w.activeTextEditor;
    return (
      current === job &&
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
  function refresh(job, final = false) {
    // An in-flight trigger schedules its own follow-up with the latest snapshot.
    if (job.refreshing || (job.timer && !final)) return;
    if (job.timer) clearTimeout(job.timer);
    const nextText = job.items?.[0]?.insertText || "";
    const multiline =
      nextText.includes("\n") || Boolean(job.shownText?.includes("\n"));
    const minInterval = multiline ? MULTILINE_REFRESH_MS : REFRESH_MS;
    const delay = final
      ? 0
      : Math.max(0, minInterval - (Date.now() - (job.lastRefresh ?? 0)));
    job.timer = setTimeout(async () => {
      job.timer = undefined;
      if (!valid(job) || !w.activeTextEditor) return cancel(job);
      const snapshot = job.items;
      const targetText = snapshot?.[0]?.insertText;
      if (!final && snapshot?.length === 1 && targetText === job.shownText)
        return;
      job.refreshing = true;
      try {
        if (w.activeTextEditor.edit && job.items.length) {
          clearTimeout(release);
          if (gap !== job) {
            gap = job;
            await v.commands.executeCommand(
              "setContext",
              "tabloom.refreshing",
              true,
            );
          }
          if (!valid(job)) return cancel(job);
        }
        // A trigger alone can reuse the still-visible item at the same cursor.
        await v.commands.executeCommand("editor.action.inlineSuggest.hide");
        if (!valid(job)) return cancel(job);
        if (job.items.length)
          await v.commands.executeCommand(
            "editor.action.inlineSuggest.trigger",
          );
        if (valid(job)) {
          // Stamp AFTER trigger finishes so ghost text stays visibly settled
          // for the full cooldown even when VS Code IPC is slow.
          job.lastRefresh = Date.now();
          job.shownText = job.items?.[0]?.insertText;
        }
      } catch {
        return cancel(job);
      } finally {
        job.refreshing = false;
      }
      if (!valid(job)) return cancel(job);
      if (job.items !== snapshot) refresh(job, job.done);
      else if (gap === job) {
        release = setTimeout(() => {
          clearGap();
          if (current === job && job.done && !job.timer && !job.refreshing)
            retire(job);
        }, 70);
      } else if (job.done) retire(job);
    }, delay);
  }
  const watch = (owner, event, fn) => {
    if (owner[event]) subscriptions.push(owner[event](fn));
  };
  watch(v.workspace, "onDidChangeTextDocument", (e) => {
    if (leading?.doc === e.document && leading.version !== e.document.version)
      leadingTab();
    if (
      committed?.doc === e.document &&
      committed.version !== e.document.version
    )
      committed = undefined;
    const job = current || completed;
    if (accepted?.doc === e.document) accepted = undefined;
    if (job?.doc !== e.document || e.document.version === job.version) return;
    const change = e.contentChanges?.[0];
    const text = job.items ? job.items[0]?.insertText : job.text;
    if (
      text &&
      e.contentChanges?.length === 1 &&
      change.rangeOffset === job.offset &&
      !change.rangeLength
    ) {
      accepted = {
        id: job.id,
        doc: e.document,
        version: e.document.version,
        start: change.rangeOffset,
        inserted: change.text.replace(/\r\n/g, "\n"),
        end: change.rangeOffset + change.text.length,
        final: job.final,
        text,
      };
    }
    completed = undefined;
    cancel();
  });
  watch(v.workspace, "onDidCloseTextDocument", (d) => {
    if (current?.doc === d) cancel();
    if (completed?.doc === d) completed = undefined;
    if (accepted?.doc === d) accepted = undefined;
    if (committed?.doc === d) committed = undefined;
  });
  function reset() {
    reports.clear();
    leadingTab();
    completed = accepted = committed = undefined;
    cancel();
  }
  watch(w, "onDidChangeActiveTextEditor", reset);
  watch(w, "onDidChangeTextEditorSelection", () => {
    const editor = w.activeTextEditor;
    if (
      leading &&
      (editor?.document !== leading.doc ||
        leading.doc.offsetAt(editor.selection.active) !== leading.offset)
    )
      leadingTab();
    if (current && !valid(current)) cancel();
  });
  subscriptions.push({ dispose: reset });
  return {
    cancel: reset,
    suspend() {
      cancel();
      clearGap();
      leadingTab();
      completed = undefined;
    },
    async provideInlineCompletionItems(doc, pos, ctx, token) {
      if (token.isCancellationRequested || triggers?.blocked?.()) return [];
      const offset = doc.offsetAt(pos);
      const timing = triggers?.consume(doc) || {};
      const started = Date.now() - (timing.elapsed || 0);
      const auto =
        timing.forcing ||
        ctx.triggerKind === (v.InlineCompletionTriggerKind?.Automatic ?? 1);
      if (auto && timing.opened && triggers.skipOpen?.(doc, pos)) return [];
      if (
        auto &&
        committed?.doc === doc &&
        committed.version === doc.version &&
        committed.offset === offset
      )
        return [];
      committed = undefined;
      const selected = ctx.selectedCompletionInfo;
      const visible = (items) => {
        if (
          !selected &&
          pos.character === 0 &&
          /^[ \t]/.test(items?.[0]?.insertText)
        )
          leadingTab(doc, offset);
        else leadingTab();
        if (!selected || !items?.length) return items;
        const { range, text } = selected;
        if (
          !range ||
          doc.offsetAt(range.end) !== offset ||
          range.start.line !== pos.line
        )
          return [];
        const typed = doc.getText(range);
        const compatible = items
          .filter((i) => (typed + i.insertText).startsWith(text))
          .map((i) => {
            const item = new v.InlineCompletionItem(
              typed + i.insertText,
              range,
            );
            item.command = i.command;
            return item;
          });
        if (!compatible.length) triggers?.log(tr("跳过：与当前选中候选不匹配"));
        return compatible;
      };
      const deliver = (job, items) => {
        if (
          token.isCancellationRequested ||
          (job.symbolCurrent && !job.symbolCurrent()) ||
          job.controller.signal.aborted ||
          doc.isClosed ||
          doc.version !== job.version
        )
          return [];
        const result = visible(items);
        if (result.length)
          job.tracker?.ready(
            job.started == null ? undefined : Date.now() - job.started,
          );
        // The replacement item includes already typed text. Only its suffix
        // can be inserted at the cursor during the hide/trigger gap.
        job.presented =
          selected && result.length
            ? items.find((i) => i.command === result[0].command)
            : result[0];
        return result;
      };
      if (
        current?.items &&
        current.doc === doc &&
        current.offset === offset &&
        valid(current)
      ) {
        return deliver(current, current.items);
      }
      cancel();
      completed = undefined;
      const controller = new AbortController();
      let resolve;
      const first = new Promise((r) => {
        resolve = r;
      });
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
      /** @type {StreamJob} */
      const job = (current = {
        tracker: track?.(),
        started:
          auto && !timing.opened && timing.elapsed != null
            ? started
            : undefined,
        id: ++serial,
        auto,
        doc,
        offset,
        version: doc.version,
        controller,
        resolve,
      });
      if (job.tracker) {
        reports.set(job.id, job.tracker);
        if (reports.size > 32) reports.delete(reports.keys().next().value);
      }
      const acceptCommand = (text, feedback) => ({
        command: "tabloom.finishStream",
        title: tr("接受流式补全"),
        arguments: [job.id, text, feedback],
      });
      const sub = token.onCancellationRequested(() => cancel(job));
      const emit = (text) => {
        if (!valid(job) || job.text === text) return;
        job.text = text;
        const initial = !job.items;
        const item = new v.InlineCompletionItem(text, new v.Range(pos, pos));
        item.command = acceptCommand(text);
        job.items = [item];
        if (initial) {
          job.lastRefresh = Date.now();
          job.shownText = text;
          sub.dispose();
          resolve(job.items);
        } else refresh(job);
      };
      const finish = (items) => {
        sub.dispose();
        if (!valid(job)) return cancel(job);
        if (!job.items) {
          // Cached and non-streaming results have no emit() snapshot.
          if ((effects?.motion || job.tracker) && items.length) {
            for (const item of items)
              item.command = acceptCommand(
                item.insertText,
                item.command?.arguments?.[0],
              );
            job.items = items;
            retire(job);
            completed.final = true;
          } else current = undefined;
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
          refresh(job, true);
        } else if (job.timer || job.shownText !== job.text) {
          // The last partial may already equal the final text but still be queued.
          refresh(job, true);
        } else if (gap !== job && !job.refreshing) retire(job);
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
