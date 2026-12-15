"use strict";
const { tr } = require("./locale");

// The editor can delay or omit automatic provider calls. Measure debounce
// from the edit, and issue a single fallback only if no provider call arrived.
function triggers(v, subscriptions, eligible, delay, onEdit) {
  const w = v.window;
  const output = w.createOutputChannel?.(tr("Tabloom · 补全触发"));
  if (output) subscriptions.push(output);
  const log = (message) =>
    output?.appendLine(new Date().toISOString() + " " + message);
  let pending, timer;
  function clear() {
    clearTimeout(timer);
    pending = undefined;
  }
  function skipOpen(doc, pos) {
    return (
      pos &&
      ((pos.line === 0 && pos.character === 0) ||
        !doc.lineAt(pos.line).text.trim())
    );
  }
  function schedule(editor, opened = false) {
    clear();
    if (!editor || !eligible(editor.document)) return;
    const doc = editor.document,
      version = doc.version;
    const entry = (pending = {
      doc,
      version,
      start: Date.now(),
      opened,
      forcing: false,
    });
    timer = setTimeout(async () => {
      if (
        pending !== entry ||
        doc.isClosed ||
        doc.version !== version ||
        editor !== w.activeTextEditor ||
        !eligible(doc)
      )
        return;
      if (!editor.selection.isEmpty || editor.selections?.length > 1)
        return log(tr("跳过：选区或多光标"));
      if (
        v.workspace
          .getConfiguration("editor", doc)
          .get("inlineSuggest.enabled") === false
      )
        return log(tr("跳过：编辑器已关闭行内建议"));
      if (opened && skipOpen(doc, editor.selection.active)) return clear();
      entry.forcing = true;
      try {
        await v.commands.executeCommand("editor.action.inlineSuggest.trigger");
      } catch {
        log(tr("编辑器无法触发行内建议"));
      } finally {
        if (pending === entry) clear();
      }
    }, delay());
  }
  if (w.onDidChangeActiveTextEditor)
    subscriptions.push(
      w.onDidChangeActiveTextEditor((editor) => schedule(editor, true)),
    );
  if (v.workspace.onDidChangeTextDocument)
    subscriptions.push(
      v.workspace.onDidChangeTextDocument((e) => {
        if (
          e.document === w.activeTextEditor?.document &&
          e.contentChanges?.length
        ) {
          onEdit?.();
          schedule(w.activeTextEditor);
        }
      }),
    );
  subscriptions.push({ dispose: clear });
  return {
    clear,
    log,
    schedule,
    skipOpen,
    consume(doc) {
      const entry = pending;
      if (entry?.doc !== doc || entry.version !== doc.version) return {};
      clear();
      return {
        forcing: entry.forcing,
        elapsed: Date.now() - entry.start,
        opened: entry.opened,
      };
    },
  };
}
module.exports = { triggers };
