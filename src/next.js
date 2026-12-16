// @ts-check
"use strict";
const { tr } = require("./locale");
const vscode = require("vscode");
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

// Balanced mode waits for a replacement or a structural edit; no idle
// requests for a single typed character or a small deletion.
function significantChange(change) {
  const code = change.text.trim();
  return (
    (change.rangeLength >= 2 && code.length >= 2) ||
    (code.length >= 6 && /[{}()=:\n]/.test(code))
  );
}

async function requestEdit(run, ctx, parent, timeoutSeconds = 3) {
  for (let attempt = 0; attempt < 2; attempt++) {
    parent.signal.throwIfAborted();
    const child = new AbortController();
    const cancel = () => child.abort();
    parent.signal.addEventListener("abort", cancel, { once: true });
    try {
      return await run(ctx, child);
    } catch (error) {
      parent.signal.throwIfAborted();
      if (error.name === "AbortError") throw error;
      const isTimeout = /timed out|超时|TIMEOUT|ETIMEDOUT|HTTP 408/.test(
        error.message,
      );
      const isNetwork =
        /Network|Connection|ECONN|EAI_AGAIN|ENOTFOUND|UND_ERR_SOCKET|网络|HTTP 5/.test(
          error.message,
        );
      if (!isTimeout && !isNetwork) throw error;
      if (attempt) {
        throw Error(
          isTimeout
            ? tr("下一处编辑超时（每次 ") +
                timeoutSeconds +
                tr(" 秒，已重试）。请更换低延迟模型或检查网络。")
            : tr("下一处编辑网络请求失败（已重试）。请测试连接并检查代理。") +
                error.message,
        );
      }
    } finally {
      parent.signal.removeEventListener("abort", cancel);
    }
  }
}

/**
 * Collect up to 40 lines around the cursor within a character budget, sorted by line number.
 * @param {any} doc
 * @param {number} cursorLine
 */
function collectContextLines(doc, cursorLine) {
  const lines = [];
  let budget = 6000;
  for (let distance = 0; distance < 41; distance++) {
    const indices = distance
      ? [cursorLine + distance, cursorLine - distance]
      : [cursorLine];
    for (const index of indices) {
      if (index < 0 || index >= doc.lineCount) continue;
      const text = doc.lineAt(index).text;
      if (text.length > Math.min(1500, budget)) continue;
      lines.push({ line: index + 1, text });
      budget -= text.length;
    }
  }
  lines.sort((a, b) => a.line - b.line);
  return lines;
}

/**
 * Compute full, changed, and inserted VS Code ranges for a proposed next edit.
 * @param {any} editor
 * @param {any} doc
 * @param {number} version
 * @param {{ line: number, before: string, after: string }} edit
 * @param {boolean} manual
 * @param {Set<number> | undefined} visited
 */
function buildPendingEdit(editor, doc, version, edit, manual, visited) {
  const { before, after, line } = edit;
  let start = 0;
  let tail = 0;
  while (start < before.length && before[start] === after[start]) start++;
  while (
    tail < Math.min(before.length, after.length) - start &&
    before.at(-tail - 1) === after.at(-tail - 1)
  ) {
    tail++;
  }
  /**
   * @param {string} text
   * @param {number} from
   * @param {number} to
   */
  const block = (text, from, to) => {
    /** @param {number} offset @returns {[number, number]} */
    const pos = (offset) => {
      const parts = text.slice(0, offset).split("\n");
      return [line - 2 + parts.length, parts.at(-1).length];
    };
    const [startLine, startCol] = pos(from);
    const [endLine, endCol] = pos(to);
    return new vscode.Range(startLine, startCol, endLine, endCol);
  };
  const span = (text) => block(text, start, text.length - tail);
  const changed = span(before);
  return {
    automatic: !manual,
    visited: visited || new Set(),
    editor,
    version,
    ...edit,
    full: block(before, 0, before.length),
    range: changed.isEmpty ? doc.lineAt(line - 1).range : changed,
    inserted: span(after),
    jumped: false,
    mark: undefined,
  };
}

/**
 * Shift already-visited line numbers after applying a multi-line replacement
 * and mark the newly inserted lines as visited.
 * @param {Set<number>} visited
 * @param {number} line
 * @param {string} before
 * @param {string} after
 */
function updateVisitedLines(visited, line, before, after) {
  const delta = after.split("\n").length - before.split("\n").length;
  if (delta) {
    const shifted = [...visited].map((num) => (num > line ? num + delta : num));
    visited.clear();
    for (const num of shifted) visited.add(num);
  }
  after.split("\n").forEach((_, index) => visited.add(line + index));
}

function createNextEditUi() {
  const { window } = vscode;
  const target = window.createTextEditorDecorationType({
    borderStyle: "dashed",
    borderWidth: "1px",
    borderColor: new vscode.ThemeColor("charts.blue"),
    rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed,
  });
  const labelStyle = {
    isWholeLine: true,
    after: {
      margin: "0 0 0 2em",
      color: new vscode.ThemeColor("editorCodeLens.foreground"),
    },
  };
  const plain = window.createTextEditorDecorationType(labelStyle);
  const original = window.createTextEditorDecorationType({
    ...labelStyle,
    backgroundColor: new vscode.ThemeColor("diffEditor.insertedTextBackground"),
  });
  const action = window.createStatusBarItem(vscode.StatusBarAlignment.Right, 52);
  action.command = "tabloom.review";
  return { target, plain, original, action };
}

function installNext({
  register,
  subscriptions,
  allowed,
  run,
  auto,
  balanced = () => false,
  timeout,
  notify,
  effects,
  suspend,
}) {
  const { window, workspace } = vscode;
  const ui = createNextEditUi();

  const state = {
    /** @type {any} */
    pending: null,
    /** @type {AbortController | null} */
    controller: null,
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    idleTimer: undefined,
    /** @type {any} */
    recentChange: null,
    /** @type {any} */
    applying: undefined,
    /** @type {Set<number> | false | undefined} */
    chaining: undefined,
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    expiryTimer: undefined,
    /** @type {(() => void) | undefined} */
    cancelFlash: undefined,
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    predictingTimer: undefined,
  };

  function redraw() {
    if (state.predictingTimer) {
      ui.action.text =
        (effects.motion ? "$(sync~spin)" : "$(sync)") + tr(" 正在预测");
    }
    const proposal = state.pending;
    if (!proposal) return;
    const { editor, range, line, after } = proposal;
    if (proposal.mark) editor.setDecorations(proposal.mark, []);
    proposal.mark = effects.enabled ? ui.plain : ui.original;
    const rows = proposal.before.split("\n");
    const proposed = after.split("\n");
    const hoverMessage = new vscode.MarkdownString().appendCodeblock(
      after,
      editor.document.languageId,
    );
    editor.setDecorations(
      proposal.mark,
      rows.map((_, rowIdx) => {
        const replacement =
          rowIdx === rows.length - 1
            ? proposed.slice(rowIdx).join(" ↵ ")
            : proposed[rowIdx];
        return {
          range: editor.document.lineAt(line - 1 + rowIdx).range,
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
    editor.setDecorations(ui.target, effects.enabled ? [range] : []);
    clearTimeout(state.expiryTimer);
    state.expiryTimer = setTimeout(reset, 15000);
  }

  function setChaining(value) {
    if (!!value !== !!state.chaining) {
      void vscode.commands.executeCommand(
        "setContext",
        "tabloom.chaining",
        !!value,
      );
    }
    state.chaining = value;
  }

  // A pending automatic prediction must not consume an indentation Tab.
  // Keep Esc and the status-bar command active, including on a blank line.
  function syncReviewKey() {
    const proposal = state.pending;
    if (!proposal) return;
    const pos = proposal.editor.selection.active;
    const indent =
      proposal.automatic &&
      !proposal.jumped &&
      !proposal.editor.document
        .lineAt(pos.line)
        .text.slice(0, pos.character)
        .trim();
    void vscode.commands.executeCommand(
      "setContext",
      "tabloom.indenting",
      !!indent,
    );
    if (!proposal.jumped) {
      ui.action.text =
        tr("$(arrow-right) 第 ") +
        proposal.line +
        (indent ? tr(" 行 · 点击跳转") : tr(" 行 · Tab 跳转"));
      ui.action.tooltip = indent
        ? tr("点击跳转，再按 Tab 应用，Esc 忽略")
        : tr("Tab 跳转，再按 Tab 应用，Esc 忽略");
    }
  }

  function reset() {
    state.applying = undefined;
    setChaining(false);
    clearTimeout(state.expiryTimer);
    clearTimeout(state.predictingTimer);
    state.predictingTimer = undefined;
    state.cancelFlash?.();
    state.cancelFlash = undefined;
    if (state.pending) {
      vscode.commands.executeCommand("setContext", "tabloom.indenting", false);
      state.pending.editor.setDecorations(ui.target, []);
      vscode.commands.executeCommand("setContext", "tabloom.hasEdit", false);
    }
    clearTimeout(state.idleTimer);
    state.controller?.abort();
    state.controller = null;
    if (state.pending) {
      state.pending.editor.setDecorations(state.pending.mark, []);
    }
    state.pending = null;
    ui.action.hide();
    state.recentChange = null;
  }

  reset.blocked = () =>
    !!(state.pending || state.applying || state.chaining);
  reset.redraw = redraw;

  function isValidProposal(proposal) {
    return (
      proposal &&
      proposal === state.pending &&
      window.activeTextEditor === proposal.editor &&
      allowed(proposal.editor.document) &&
      proposal.editor.document.version === proposal.version &&
      proposal.before
        .split("\n")
        .every(
          (text, idx) =>
            proposal.editor.document.lineAt(proposal.line - 1 + idx).text ===
            text,
        )
    );
  }

  async function review() {
    const proposal = state.pending;
    if (!isValidProposal(proposal)) {
      reset();
      return window.showInformationMessage(tr("没有可用建议，或文档已变化"));
    }
    const editor = proposal.editor;
    if (editor.selections?.length > 1 || editor.selection.isEmpty === false) {
      return reset();
    }
    if (!proposal.jumped) {
      proposal.jumped = true;
      syncReviewKey();
      editor.selection = new vscode.Selection(
        proposal.full.start,
        proposal.full.start,
      );
      editor.revealRange(
        proposal.full,
        vscode.TextEditorRevealType.InCenterIfOutsideViewport,
      );
      state.cancelFlash = effects.flash(editor, proposal.range);
      ui.action.text = tr("$(check) Tab 应用 · Esc 忽略");
      clearTimeout(state.expiryTimer);
      state.expiryTimer = setTimeout(reset, 15000);
      return;
    }
    if (!editor.selection.active.isEqual(proposal.full.start)) return reset();
    reset();
    state.applying = proposal;
    try {
      const applied = await editor.edit((builder) =>
        builder.replace(proposal.full, proposal.after),
      );
      if (!applied) {
        return window.showWarningMessage(tr("文档已变化，未应用建议"));
      }
      if (
        state.applying !== proposal ||
        editor.document.version !== proposal.version + 1 ||
        window.activeTextEditor !== editor
      ) {
        return;
      }
      effects.flash(editor, proposal.inserted);
      if (auto() && !balanced() && allowed(editor.document)) {
        const visited = proposal.visited;
        updateVisitedLines(visited, proposal.line, proposal.before, proposal.after);
        state.recentChange = {
          line: proposal.line,
          inserted: proposal.after.slice(-180),
          removedCharacters: proposal.before.length,
        };
        state.applying = undefined;
        await predict(false, visited);
      }
    } finally {
      if (state.applying === proposal) state.applying = undefined;
    }
  }

  async function predict(manual, visited) {
    if (state.applying) return;
    if (manual && state.pending && isValidProposal(state.pending)) {
      return review();
    }
    const editor = window.activeTextEditor;
    if (!editor || !allowed(editor.document)) {
      if (manual) {
        window.showInformationMessage(tr("请先启用连接，并打开允许补全的代码文件"));
      }
      return;
    }
    const doc = editor.document;
    const version = doc.version;
    const pos = editor.selection.active;
    const cursor = pos.line;
    const change = state.recentChange;
    reset();
    setChaining(visited);
    const ctx = {
      task: "next-edit",
      language: doc.languageId,
      cursor: { line: cursor + 1, column: pos.character + 1 },
      change,
      lines: collectContextLines(doc, cursor),
    };
    const req = (state.controller = new AbortController());
    if (manual || visited) {
      state.predictingTimer = setTimeout(() => {
        redraw();
        ui.action.show();
      }, 150);
    }
    try {
      const onFirstChunk = () => {
        if (state.controller !== req || !state.predictingTimer) return;
        clearTimeout(state.predictingTimer);
        state.predictingTimer = undefined;
        ui.action.hide();
      };
      const timeoutSec =
        typeof timeout === "function" ? timeout(Boolean(manual)) : 3;
      const raw = await requestEdit(
        (input, child) => run(input, child, onFirstChunk, timeoutSec),
        ctx,
        req,
        timeoutSec,
      );
      if (
        req.signal.aborted ||
        editor !== window.activeTextEditor ||
        doc.version !== version
      ) {
        return;
      }
      const edit = parseEdit(raw || "{}", ctx);
      notify?.("");
      if (
        !edit ||
        (visited &&
          edit.before.split("\n").some((_, idx) => visited.has(edit.line + idx)))
      ) {
        if (manual) window.showInformationMessage(tr("没有可预测的下一处编辑"));
        return;
      }
      clearTimeout(state.predictingTimer);
      state.predictingTimer = undefined;
      state.pending = buildPendingEdit(
        editor,
        doc,
        version,
        edit,
        Boolean(manual),
        visited,
      );
      suspend?.();
      redraw();
      syncReviewKey();
      ui.action.show();
      vscode.commands.executeCommand("setContext", "tabloom.hasEdit", true);
    } catch (error) {
      if (error.name === "AbortError") return;
      if (error.code === "STALE_EDIT") {
        if (manual) window.showInformationMessage(tr("没有可预测的下一处编辑"));
        return;
      }
      if (!req.signal.aborted) {
        if (manual) window.showErrorMessage(error.message);
        else notify(error.message);
      }
    } finally {
      if (state.controller === req) {
        setChaining(false);
        clearTimeout(state.predictingTimer);
        state.predictingTimer = undefined;
        state.controller = null;
        if (!state.pending) ui.action.hide();
      }
    }
  }

  function isAppliedSelfEdit(event) {
    return (
      state.applying &&
      state.applying.editor.document === event.document &&
      event.document.version === state.applying.version + 1 &&
      event.contentChanges.length === 1 &&
      event.contentChanges[0].text.replace(/\r\n/g, "\n") ===
        state.applying.after
    );
  }

  subscriptions.push(
    ui.target,
    ui.plain,
    ui.original,
    ui.action,
    workspace.onDidCloseTextDocument((doc) => {
      if (
        state.pending?.editor.document === doc ||
        window.activeTextEditor?.document === doc
      ) {
        reset();
      }
    }),
    window.onDidChangeActiveTextEditor(reset),
    workspace.onDidChangeTextDocument((event) => {
      if (
        !event.contentChanges.length ||
        window.activeTextEditor?.document !== event.document
      ) {
        return;
      }
      // editor.edit emits the change before its promise resolves. Do not
      // schedule another idle prediction or a completion for this edit.
      if (isAppliedSelfEdit(event)) return;
      reset();
      if (!allowed(event.document)) return;
      const lastChange = event.contentChanges.at(-1);
      state.recentChange = {
        line: lastChange.range.start.line + 1,
        inserted: lastChange.text.slice(-180),
        removedCharacters: lastChange.rangeLength,
      };
      if (
        auto() &&
        !event.reason &&
        shouldAutoPredict(event.document, lastChange) &&
        (!balanced() || significantChange(lastChange))
      ) {
        state.idleTimer = setTimeout(() => predict(false), 1600);
      }
    }),
  );

  if (window.onDidChangeTextEditorSelection) {
    subscriptions.push(
      window.onDidChangeTextEditorSelection((event) => {
        if (
          state.pending &&
          !state.pending.jumped &&
          event.textEditor === state.pending.editor
        ) {
          syncReviewKey();
        }
        if (
          state.pending?.jumped &&
          event.textEditor === state.pending.editor &&
          !event.textEditor.selection.active.isEqual(state.pending.full.start)
        ) {
          reset();
        }
      }),
    );
  }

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
  significantChange,
};
