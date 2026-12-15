// @ts-check
"use strict";
const { tr } = require("./locale");
const v = require("vscode");
const { parseEdit } = require("./services");
/**
 * Compute next-edit request timeout (seconds) from existing `tabloom.timeout`
 * without introducing a new setting.
 * @param {number} [baseTimeout]
 * @param {boolean} [manual]
 */
function nextEditTimeout(baseTimeout, manual) {
  const configured =
    Number.isFinite(baseTimeout) && baseTimeout > 0
      ? Math.round(baseTimeout)
      : 30;
  return manual
    ? Math.max(3, Math.min(configured, 120))
    : Math.max(3, Math.min(configured, 12));
}

/**
 * Filter low-value edits that should not fire a billable idle next-edit request.
 * @param {any} doc
 * @param {any} change
 */
function shouldAutoPredict(doc, change) {
  if (!change) return false;
  const text = typeof change.text === "string" ? change.text : "";
  const removed = Number(change.rangeLength) || 0;
  const hasCodeInsert = /\S/.test(text);
  if (!hasCodeInsert && removed < 2) return false;
  const lineIdx = change.range?.start?.line;
  if (
    typeof lineIdx === "number" &&
    doc &&
    typeof doc.lineAt === "function" &&
    lineIdx >= 0 &&
    (typeof doc.lineCount !== "number" || lineIdx < doc.lineCount)
  ) {
    const lineText = doc.lineAt(lineIdx)?.text || "";
    const trimmed = lineText.trim();
    if (!trimmed && !removed) return false;
    if (/^(?:\/\/|#|\/\*|\*(?:\s|$)|--\s)/.test(trimmed)) return false;
  }
  return true;
}

async function requestEdit(run, ctx, parent, timeoutSeconds = 3) {
  for (let attempt = 0; attempt < 2; attempt++) {
    parent.signal.throwIfAborted();
    const child = new AbortController();
    const cancel = () => child.abort();
    parent.signal.addEventListener("abort", cancel, { once: true });
    try {
      return await run(ctx, child);
    } catch (e) {
      parent.signal.throwIfAborted();
      if (e.name === "AbortError") throw e;
      const timeout = /timed out|超时|TIMEOUT|ETIMEDOUT|HTTP 408/.test(
        e.message,
      );
      const network =
        /Network|Connection|ECONN|EAI_AGAIN|ENOTFOUND|UND_ERR_SOCKET|网络|HTTP 5/.test(
          e.message,
        );
      if (!timeout && !network) throw e;
      if (attempt)
        throw Error(
          timeout
            ? tr("下一处编辑超时（每次 ") +
                timeoutSeconds +
                tr(" 秒，已重试）。请更换低延迟模型或检查网络。")
            : tr("下一处编辑网络请求失败（已重试）。请测试连接并检查代理。") +
                e.message,
        );
    } finally {
      parent.signal.removeEventListener("abort", cancel);
    }
  }
}
function installNext({
  register,
  subscriptions,
  allowed,
  run,
  auto,
  timeout,
  notify,
  effects,
  suspend,
}) {
  const w = v.window;
  let pending, ctrl, timer, recent, applying, chaining;
  reset.blocked = () => !!(pending || applying || chaining);
  let expiry, cancelFlash, predicting;
  const target = w.createTextEditorDecorationType({
    borderStyle: "dashed",
    borderWidth: "1px",
    borderColor: new v.ThemeColor("charts.blue"),
    rangeBehavior: v.DecorationRangeBehavior.ClosedClosed,
  });
  const label = {
    isWholeLine: true,
    after: {
      margin: "0 0 0 2em",
      color: new v.ThemeColor("editorCodeLens.foreground"),
    },
  };
  const plain = w.createTextEditorDecorationType(label);
  const original = w.createTextEditorDecorationType({
    ...label,
    backgroundColor: new v.ThemeColor("diffEditor.insertedTextBackground"),
  });
  const action = w.createStatusBarItem(v.StatusBarAlignment.Right, 52);
  action.command = "tabloom.review";
  function redraw() {
    if (predicting)
      action.text =
        (effects.motion ? "$(sync~spin)" : "$(sync)") + tr(" 正在预测");
    if (!pending) return;
    const { editor, range, line, after } = pending;
    if (pending.mark) editor.setDecorations(pending.mark, []);
    pending.mark = effects.enabled ? plain : original;
    const rows = pending.before.split("\n");
    const proposed = after.split("\n");
    const hoverMessage = new v.MarkdownString().appendCodeblock(
      after,
      editor.document.languageId,
    );
    editor.setDecorations(
      pending.mark,
      rows.map((_, i) => {
        const replacement =
          i === rows.length - 1 ? proposed.slice(i).join(" ↵ ") : proposed[i];
        return {
          range: editor.document.lineAt(line - 1 + i).range,
          hoverMessage,
          renderOptions: {
            after: {
              contentText:
                "→ " +
                (replacement === undefined
                  ? tr("删除此行")
                  : replacement.trim() || tr("清空此行")),
            },
          },
        };
      }),
    );
    editor.setDecorations(target, effects.enabled ? [range] : []);
    clearTimeout(expiry);
    expiry = setTimeout(reset, 15000);
  }
  reset.redraw = redraw;
  function chain(value) {
    if (!!value !== !!chaining)
      void v.commands.executeCommand("setContext", "tabloom.chaining", !!value);
    chaining = value;
  }
  // A pending automatic prediction must not consume an indentation Tab.
  // Keep Esc and the status-bar command active, including on a blank line.
  function reviewKey() {
    const p = pending;
    if (!p) return;
    const pos = p.editor.selection.active;
    const indent =
      p.automatic &&
      !p.jumped &&
      !p.editor.document.lineAt(pos.line).text.slice(0, pos.character).trim();
    void v.commands.executeCommand("setContext", "tabloom.indenting", !!indent);
    if (!p.jumped) {
      action.text =
        tr("$(arrow-right) 第 ") +
        p.line +
        (indent ? tr(" 行 · 点击跳转") : tr(" 行 · Tab 跳转"));
      action.tooltip = indent
        ? tr("点击跳转，再按 Tab 应用，Esc 忽略")
        : tr("Tab 跳转，再按 Tab 应用，Esc 忽略");
    }
  }
  function reset() {
    applying = undefined;
    chain(false);
    clearTimeout(expiry);
    clearTimeout(predicting);
    predicting = undefined;
    cancelFlash?.();
    cancelFlash = undefined;
    if (pending)
      v.commands.executeCommand("setContext", "tabloom.indenting", false);
    if (pending) pending.editor.setDecorations(target, []);
    if (pending)
      v.commands.executeCommand("setContext", "tabloom.hasEdit", false);
    clearTimeout(timer);
    ctrl?.abort();
    ctrl = null;
    if (pending) pending.editor.setDecorations(pending.mark, []);
    pending = null;
    action.hide();
    recent = null;
  }
  function valid(p) {
    return (
      p &&
      p === pending &&
      w.activeTextEditor === p.editor &&
      allowed(p.editor.document) &&
      p.editor.document.version === p.version &&
      p.before
        .split("\n")
        .every(
          (text, i) => p.editor.document.lineAt(p.line - 1 + i).text === text,
        )
    );
  }
  async function review() {
    const p = pending;
    if (!valid(p)) {
      reset();
      return w.showInformationMessage(tr("没有可用建议，或文档已变化"));
    }
    const editor = p.editor;
    if (editor.selections?.length > 1 || editor.selection.isEmpty === false)
      return reset();
    if (!p.jumped) {
      p.jumped = true;
      reviewKey();
      editor.selection = new v.Selection(p.full.start, p.full.start);
      editor.revealRange(
        p.full,
        v.TextEditorRevealType.InCenterIfOutsideViewport,
      );
      cancelFlash = effects.flash(editor, p.range);
      action.text = tr("$(check) Tab 应用 · Esc 忽略");
      clearTimeout(expiry);
      expiry = setTimeout(reset, 15000);
      return;
    }
    if (!editor.selection.active.isEqual(p.full.start)) return reset();
    reset();
    applying = p;
    try {
      if (!(await editor.edit((b) => b.replace(p.full, p.after))))
        return w.showWarningMessage(tr("文档已变化，未应用建议"));
      if (
        applying !== p ||
        editor.document.version !== p.version + 1 ||
        w.activeTextEditor !== editor
      )
        return;
      effects.flash(editor, p.inserted);
      if (auto() && allowed(editor.document)) {
        const visited = p.visited;
        const delta = p.after.split("\n").length - p.before.split("\n").length;
        if (delta) {
          const shifted = [...visited].map((n) => (n > p.line ? n + delta : n));
          visited.clear();
          for (const n of shifted) visited.add(n);
        }
        p.after.split("\n").forEach((_, i) => visited.add(p.line + i));
        recent = {
          line: p.line,
          inserted: p.after.slice(-180),
          removedCharacters: p.before.length,
        };
        applying = undefined;
        await predict(false, visited);
      }
    } finally {
      if (applying === p) applying = undefined;
    }
  }
  async function predict(manual, visited) {
    if (applying) return;
    if (manual && pending && valid(pending)) return review();
    const editor = w.activeTextEditor;
    if (!editor || !allowed(editor.document)) {
      if (manual)
        w.showInformationMessage(tr("请先启用连接，并打开允许补全的代码文件"));
      return;
    }
    const doc = editor.document,
      version = doc.version,
      pos = editor.selection.active,
      cursor = pos.line;
    const change = recent;
    reset();
    chain(visited);
    const lines = [];
    let budget = 6000;
    for (let d = 0; d < 41; d++) {
      for (const i of d ? [cursor + d, cursor - d] : [cursor]) {
        if (i < 0 || i >= doc.lineCount) continue;
        const text = doc.lineAt(i).text;
        if (text.length > Math.min(1500, budget)) continue;
        lines.push({ line: i + 1, text });
        budget -= text.length;
      }
    }
    lines.sort((a, b) => a.line - b.line);
    const ctx = {
      task: "next-edit",
      language: doc.languageId,
      cursor: { line: cursor + 1, column: pos.character + 1 },
      change,
      lines,
    };
    const req = (ctrl = new AbortController());
    if (manual || visited) {
      predicting = setTimeout(() => {
        redraw();
        action.show();
      }, 150);
    }
    try {
      const first = () => {
        if (ctrl !== req || !predicting) return;
        clearTimeout(predicting);
        predicting = undefined;
        action.hide();
      };
      const timeoutSec =
        typeof timeout === "function" ? timeout(Boolean(manual)) : 3;
      const raw = await requestEdit(
        (input, child) => run(input, child, first, timeoutSec),
        ctx,
        req,
        timeoutSec,
      );
      if (
        req.signal.aborted ||
        editor !== w.activeTextEditor ||
        doc.version !== version
      )
        return;
      const edit = parseEdit(raw || "{}", ctx);
      notify?.("");
      if (
        !edit ||
        (visited &&
          edit.before.split("\n").some((_, i) => visited.has(edit.line + i)))
      ) {
        if (manual) w.showInformationMessage(tr("没有可预测的下一处编辑"));
        return;
      }
      clearTimeout(predicting);
      predicting = undefined;
      const { before, after, line } = edit;
      let start = 0,
        tail = 0;
      while (start < before.length && before[start] === after[start]) start++;
      while (
        tail < Math.min(before.length, after.length) - start &&
        before.at(-tail - 1) === after.at(-tail - 1)
      )
        tail++;
      const block = (text, from, to) => {
        /** @param {number} n @returns {[number, number]} */
        const pos = (n) => {
          const parts = text.slice(0, n).split("\n");
          return [line - 2 + parts.length, parts.at(-1).length];
        };
        const [sl, sc] = pos(from);
        const [el, ec] = pos(to);
        return new v.Range(sl, sc, el, ec);
      };
      const span = (text) => block(text, start, text.length - tail);
      const changed = span(before);
      pending = {
        automatic: !manual,
        visited: visited || new Set(),
        editor,
        version,
        ...edit,
        full: block(before, 0, before.length),
        range: changed.isEmpty ? doc.lineAt(line - 1).range : changed,
        inserted: span(after),
      };
      suspend?.();
      redraw();
      reviewKey();
      action.show();
      v.commands.executeCommand("setContext", "tabloom.hasEdit", true);
    } catch (e) {
      if (e.name === "AbortError") return;
      if (e.code === "STALE_EDIT") {
        if (manual) w.showInformationMessage(tr("没有可预测的下一处编辑"));
        return;
      }
      if (!req.signal.aborted) {
        if (manual) w.showErrorMessage(e.message);
        else notify(e.message);
      }
    } finally {
      if (ctrl === req) {
        chain(false);
        clearTimeout(predicting);
        predicting = undefined;
        ctrl = null;
        if (!pending) action.hide();
      }
    }
  }
  subscriptions.push(
    target,
    plain,
    original,
    action,
    v.workspace.onDidCloseTextDocument((doc) => {
      if (
        pending?.editor.document === doc ||
        w.activeTextEditor?.document === doc
      )
        reset();
    }),
    w.onDidChangeActiveTextEditor(reset),
    v.workspace.onDidChangeTextDocument((e) => {
      if (
        !e.contentChanges.length ||
        w.activeTextEditor?.document !== e.document
      )
        return;
      // editor.edit emits the change before its promise resolves. Do not
      // schedule another idle prediction or a completion for this edit.
      if (
        applying &&
        applying.editor.document === e.document &&
        e.document.version === applying.version + 1 &&
        e.contentChanges.length === 1 &&
        e.contentChanges[0].text.replace(/\r\n/g, "\n") === applying.after
      )
        return;
      reset();
      if (!allowed(e.document)) return;
      const c = e.contentChanges.at(-1);
      recent = {
        line: c.range.start.line + 1,
        inserted: c.text.slice(-180),
        removedCharacters: c.rangeLength,
      };
      if (auto() && !e.reason && shouldAutoPredict(e.document, c))
        timer = setTimeout(() => predict(false), 1600);
    }),
  );
  if (w.onDidChangeTextEditorSelection)
    subscriptions.push(
      w.onDidChangeTextEditorSelection((e) => {
        if (pending && !pending.jumped && e.textEditor === pending.editor)
          reviewKey();
        if (
          pending?.jumped &&
          e.textEditor === pending.editor &&
          !e.textEditor.selection.active.isEqual(pending.full.start)
        )
          reset();
      }),
    );
  subscriptions.push({ dispose: reset });
  register("next", () => predict(true));
  register("review", review);
  register("dismiss", reset);
  return reset;
}
module.exports = {
  installNext,
  requestEdit,
  nextEditTimeout,
  shouldAutoPredict,
};
