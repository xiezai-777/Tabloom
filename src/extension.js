"use strict";
const { tr } = require("./locale");
const v = require("vscode");
const { window: w, workspace: ws, commands } = v;
const names = {
  responses: "OpenAI Responses",
  chat: "OpenAI Chat Completions",
  messages: "Anthropic Messages",
  ollama: "Ollama",
};
let conflicts;
async function activate(context) {
  require("./locale").setLanguage(v.env?.language ?? "zh-cn");
  const { globalState, subscriptions } = context;

  const { measurements, nextEditProfile } = require("./services");
  const metrics = measurements();
  let panel, resetNext;
  const history = require("./history").history(globalState);
  const usage = require("./usage").usage(history, () => panel?.update());
  subscriptions.push(history);

  const requests = require("./requests").connectionRequests();
  const conn = require("./connections").connections(v, context, requests, {
    reset,
    names,
    refresh: () => conflicts.refresh(),
    removed: (id) => {
      void history.clear(id);
      metrics.clear();
      usage.clear();
      panel.update("init");
    },
  });
  const { save, select, remove } = conn;
  const { prefs, options, config, excluded } = require("./settings").settings(
    v,
    ws,
  );
  const access = require("./symbolAccess").symbolAccess(
    v,
    context,
    conn,
    options,
    excluded,
    reset,
  );
  const symbols = require("./symbols").index(
    v,
    conn,
    access.effective,
    excluded,
  );
  subscriptions.push(access, symbols);
  history.configure(config().get("usageHistory"));
  const memory = require("./cache").completionCache(
    v,
    subscriptions,
    conn,
    excluded,
    run,
  );
  const { forget, learning, acceptance } = require("./adapt").feedbackStore({
    commands,
    subscriptions,
    globalState,
    config,
    reset,
  });
  conflicts = require("./conflicts").createConflicts(
    v,
    globalState,
    () =>
      !!conn.profile && !conn.paused && ws.isTrusted && config().get("auto"),
    () => panel?.update(),
  );
  const { visuals } = require("./visual");
  const effects = visuals(v, subscriptions);
  const ui = require("./status").statusView(
    v,
    subscriptions,
    conn,
    metrics,
    effects,
    names,
  );
  function reset() {
    access.invalidate();
    completion.clear();
    symbols.reset();
    ui.failure = "";
    resetNext?.();
    ui.render();
    panel?.update();
  }
  const register = (id, fn) =>
    subscriptions.push(
      commands.registerCommand("tabloom." + id, async (...args) => {
        try {
          return await fn(...args);
        } catch (e) {
          if (e.name !== "AbortError")
            w.showErrorMessage("Tabloom · " + e.message);
        }
      }),
    );
  async function run(p, opt, ctx, ctrl) {
    try {
      return await requests.run(p.id, ctrl, () =>
        metrics.run(p, opt, ctx, ctrl),
      );
    } finally {
      ui.render();
      panel?.update();
    }
  }
  function systemMotion(value) {
    if (!effects.systemMotion(value)) return;
    resetNext?.redraw?.();
    ui.render();
    panel?.update();
  }
  require("./motion").desktopMotion(v, context, systemMotion);
  register("projectSymbols", access.manage);
  panel = require("./panel").dashboard({
    projectSymbols: access.manage,
    systemMotion,
    conflicts,
    requests,
    state: () => conn.state,
    stats: (p) => ({
      ...metrics.get(p),
      usage: usage.snapshot(p),
      history: history.summary(p),
    }),
    clearHistory: () => history.clear(),
    effects,
    host:
      context.extension?.extensionKind === v.ExtensionKind?.Workspace &&
      (v.env?.remoteName || (v.env?.uiKind && v.env.uiKind === v.UIKind?.Web))
        ? tr("远程工作区 · localhost 指向服务器")
        : "",
    options,
    prefs,
    forget,
    save,
    remove,
    select,
    test: (p) => actions.test(p),
  });
  subscriptions.push(
    requests,
    panel,
    {
      dispose: () => {
        resetNext?.();
      },
    },
    ws.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("tabloom.usageHistory"))
        history.configure(config().get("usageHistory"));
      const visual = e.affectsConfiguration("tabloom.visualEffects");
      if (visual || e.affectsConfiguration("workbench.reduceMotion")) {
        effects.configure();
        resetNext?.redraw?.();
        ui.render();
        panel.update();
      }
      if (
        e.affectsConfiguration("tabloom") &&
        (!visual ||
          Object.keys(
            require("../package.json").contributes.configuration.properties,
          ).some(
            (key) =>
              key !== "tabloom.visualEffects" && e.affectsConfiguration(key),
          ))
      )
        reset();
      if (
        e.affectsConfiguration("github.copilot.enable") ||
        e.affectsConfiguration("github.copilot.nextEditSuggestions.enabled")
      )
        conflicts.settingsChanged();
      if (e.affectsConfiguration("tabloom.auto")) conflicts.refresh();
    }),
  );
  if (v.extensions)
    subscriptions.push(v.extensions.onDidChange(conflicts.refresh));
  const actions = require("./commands").commandsFor(v, context, {
    conn,
    ui,
    names,
    register,
    options,
    excluded,
    config,
    requests,
    forget,
    run,
    panel,
  });
  resetNext = require("./next").installNext({
    register,
    subscriptions,
    effects,
    allowed: (doc) =>
      conn.profile &&
      !conn.paused &&
      ws.isTrusted &&
      ["file", "untitled", "vscode-remote"].includes(doc.uri.scheme) &&
      !excluded(doc, options()),
    run: async (ctx, ctrl, onFirst) => {
      const editOptions = {
        ...options(),
        maxTokens: config().get("commentTokens"),
        timeout: 3,
        onFirst,
      };
      return run(nextEditProfile(conn.profile), editOptions, ctx, ctrl);
    },
    auto: () => config().get("autoNext"),
    suspend: () => completion.suspend(),
    notify: (msg) => {
      ui.failure = msg;
      ui.render();
    },
  });
  const completion = require("./scheduler").scheduler(v, subscriptions, {
    blocked: () => resetNext?.blocked?.(),
    usage,
    conn,
    symbols,
    memory,
    options: access.effective,
    completed: access.completed,
    config,
    excluded,
    run,
    effects,
    learning,
    acceptance,
    ui,
  });
  const { provider, triggers } = completion;
  subscriptions.push(
    v.languages.registerInlineCompletionItemProvider(
      ["file", "untitled", "vscode-remote"].map((scheme) => ({ scheme })),
      provider,
    ),
  );
  await conn.reload();
  triggers.schedule(w.activeTextEditor, true);
}
function deactivate() {
  return conflicts?.shutdown();
}
module.exports = { activate, deactivate };
