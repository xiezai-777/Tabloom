"use strict";

function visuals(v, subscriptions) {
  const { window: w, workspace: ws } = v;
  const steps = [21, 14, 8, 4].map((alpha) =>
    w.createTextEditorDecorationType({
      // Mix only the background, leaving syntax colors and text opacity intact.
      backgroundColor: `color-mix(in srgb, var(--vscode-charts-blue) ${alpha}%, transparent)`,
      rangeBehavior: v.DecorationRangeBehavior.ClosedClosed,
    }),
  );
  let active,
    enabled,
    motion,
    reduced = false;
  function clear() {
    if (!active) return;
    const { editor, type, timer } = active;
    active = undefined;
    clearTimeout(timer);
    editor.setDecorations(type, []);
  }
  function configure() {
    clear();
    enabled = ws.getConfiguration("tabloom").get("visualEffects", true);
    const mode = ws.getConfiguration("workbench").get("reduceMotion");
    motion = enabled && mode !== "on" && !(mode === "auto" && reduced);
  }
  configure();
  function flash(editor, range) {
    clear();
    const doc = editor.document,
      version = doc.version;
    if (
      !motion ||
      range.isEmpty ||
      doc.isClosed ||
      w.activeTextEditor !== editor
    )
      return;
    const owner = {};
    function show(i) {
      clear();
      if (
        !steps[i] ||
        doc.isClosed ||
        doc.version !== version ||
        w.activeTextEditor !== editor
      )
        return;
      editor.setDecorations(steps[i], [range]);
      active = {
        owner,
        editor,
        type: steps[i],
        timer: setTimeout(() => show(i + 1), 190),
      };
    }
    show(0);
    return () => {
      if (active?.owner === owner) clear();
    };
  }
  subscriptions.push(
    { dispose: clear },
    ...steps,
    w.onDidChangeActiveTextEditor(clear),
    w.onDidChangeTextEditorSelection((e) => {
      if (active?.editor === e.textEditor) clear();
    }),
    ws.onDidChangeTextDocument((e) => {
      if (active?.editor.document === e.document && e.contentChanges?.length)
        clear();
    }),
    ws.onDidCloseTextDocument((doc) => {
      if (active?.editor.document === doc) clear();
    }),
  );
  return {
    configure,
    systemMotion(value) {
      if (typeof value !== "boolean" || reduced === value) return false;
      reduced = value;
      if (ws.getConfiguration("workbench").get("reduceMotion") !== "auto")
        return false;
      configure();
      return true;
    },
    flash,
    clear,
    get enabled() {
      return enabled;
    },
    get motion() {
      return motion;
    },
  };
}

function latencyColor(ms) {
  return ms > 1500
    ? "charts.red"
    : ms >= 800
      ? "charts.yellow"
      : "charts.green";
}

module.exports = { visuals, latencyColor };
