"use strict";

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
      entries.delete(key);
      entries.set(key, entry);
      return entry;
    },
    put(key, { doc, texts, feedback, expanded }) {
      if (!texts.length) return;
      entries.delete(key);
      entries.set(key, { doc, texts, feedback, expanded });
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
function streamingProvider(v, subscriptions, produce) {
  const w = v.window;
  let current,
    completed,
    accepted,
    serial = 0;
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
  // The editor may commit an older snapshot while a refresh is in transit.
  // Append only the missing part of that exact, single insertion.
  if (v.commands.registerCommand)
    subscriptions.push(
      v.commands.registerCommand("tabloom.finishStream", async (id, shown) => {
        const a = accepted;
        accepted = undefined;
        const editor = w.activeTextEditor;
        if (
          !a ||
          a.id !== id ||
          editor?.document !== a.doc ||
          a.doc.version !== a.version ||
          a.inserted !== shown ||
          !a.text.startsWith(shown) ||
          a.text === shown
        )
          return;
        const end = a.doc.positionAt(a.end);
        await editor.edit(
          (edit) => edit.insert(end, a.text.slice(shown.length)),
          { undoStopBefore: false, undoStopAfter: true },
        );
      }),
    );
  function cancel(job = current) {
    if (!job || job !== current) return;
    current = undefined;
    clearTimeout(job.timer);
    job.controller.abort();
    job.resolve([]);
  }
  function valid(job) {
    const editor = w.activeTextEditor;
    return (
      current === job &&
      !job.controller.signal.aborted &&
      !job.doc.isClosed &&
      job.doc.version === job.version &&
      (!editor ||
        (editor.document === job.doc &&
          (!editor.selection ||
            job.doc.offsetAt(editor.selection.active) === job.offset)))
    );
  }
  function refresh(job) {
    if (job.timer || job.refreshing) return;
    job.timer = setTimeout(async () => {
      job.timer = undefined;
      if (!valid(job) || !w.activeTextEditor) return cancel(job);
      job.refreshing = true;
      const snapshot = job.items;
      try {
        // A trigger alone can reuse the still-visible item at the same cursor.
        await v.commands.executeCommand("editor.action.inlineSuggest.hide");
        if (!valid(job)) return;
        if (job.items.length)
          await v.commands.executeCommand(
            "editor.action.inlineSuggest.trigger",
          );
      } catch {
        return cancel(job);
      } finally {
        job.refreshing = false;
      }
      if (!valid(job)) return cancel(job);
      if (job.items !== snapshot) refresh(job);
      else if (job.done) retire(job);
    }, 0);
  }
  const watch = (owner, event, fn) => {
    if (owner[event]) subscriptions.push(owner[event](fn));
  };
  watch(v.workspace, "onDidChangeTextDocument", (e) => {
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
        inserted: change.text.replace(/\r\n/g, "\n"),
        end: change.rangeOffset + change.text.length,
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
  });
  function reset() {
    completed = accepted = undefined;
    cancel();
  }
  watch(w, "onDidChangeActiveTextEditor", reset);
  watch(w, "onDidChangeTextEditorSelection", () => {
    if (current && !valid(current)) cancel();
  });
  subscriptions.push({ dispose: reset });
  return {
    cancel: reset,
    async provideInlineCompletionItems(doc, pos, ctx, token) {
      if (token.isCancellationRequested) return [];
      const offset = doc.offsetAt(pos);
      if (ctx.selectedCompletionInfo) {
        cancel();
        return [];
      }
      if (
        current?.items &&
        current.doc === doc &&
        current.offset === offset &&
        valid(current)
      )
        return current.items;
      cancel();
      completed = undefined;
      const controller = new AbortController();
      let resolve;
      const first = new Promise((r) => {
        resolve = r;
      });
      const job = (current = {
        id: ++serial,
        doc,
        offset,
        version: doc.version,
        controller,
        resolve,
      });
      const sub = token.onCancellationRequested(() => cancel(job));
      const emit = (text) => {
        if (!valid(job) || job.text === text) return;
        job.text = text;
        const initial = !job.items;
        const item = new v.InlineCompletionItem(text, new v.Range(pos, pos));
        item.command = {
          command: "tabloom.finishStream",
          title: "接受流式补全",
          arguments: [job.id, text],
        };
        job.items = [item];
        if (initial) {
          sub.dispose();
          resolve(job.items);
        } else refresh(job);
      };
      const finish = (items) => {
        sub.dispose();
        if (!valid(job)) return cancel(job);
        if (!job.items) {
          current = undefined;
          resolve(items);
          return;
        }
        job.done = true;
        if (
          items.length !== 1 ||
          items[0].insertText !== job.text ||
          items[0].command
        ) {
          job.items = items;
          refresh(job);
        } else if (!job.timer && !job.refreshing) retire(job);
      };
      produce(doc, pos, ctx, controller, emit).then(finish, () => finish([]));
      const result = await first;
      return token.isCancellationRequested ||
        controller.signal.aborted ||
        doc.version !== job.version
        ? []
        : job.items || result;
    },
  };
}
module.exports = { recentCompletions, streamingProvider };
