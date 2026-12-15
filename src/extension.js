// @ts-check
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
      adaptive?.reset(id);
      panel.update("init");
    },
  });
  const { save, select, remove } = conn;
  const {
    prefs,
    options,
    config,
    excluded,
    overrides,
    resetPreview,
    resetDefaults,
    migrateUpgrade,
  } = require("./settings").settings(v, ws, globalState);
  const adaptive = require("./adaptive").createAdaptive(
    options().adaptiveControls,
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
  history.configure(options().usageHistory);
  const memory = require("./cache").completionCache(
    v,
    subscriptions,
    conn,
    excluded,
    run,
    adaptive,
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
      !!conn.profile && !conn.paused && ws.isTrusted && options().auto,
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
    projectStatus: access.status,
    setProjectAccess: access.setFolder,
    systemMotion,
    conflicts,
    requests,
    state: () => conn.state,
    paused: () => conn.paused,
    togglePause: () => conn.toggle(),
    failure: () => ui.failure,
    stats: (p) => ({
      ...metrics.get(p),
      usage: usage.snapshot(p),
      today: history.today(p) || usage.today(p),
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
    overrides: (p) => overrides(p),
    resetPreview,
    resetDefaults: async () => {
      const cleared = await resetDefaults();
      adaptive.reset();
      await forget();
      return cleared;
    },
    prefs,
    forget,
    save,
    remove,
    select,
    test: (p) => actions.test(p),
    openSettings: () =>
      commands.executeCommand(
        "workbench.action.openSettings",
        "@ext:" + context.extension?.id,
      ),
    inspectStyle: () => commands.executeCommand("tabloom.inspectStyle"),
    clearConnections: () => commands.executeCommand("tabloom.clear"),
    quickSetup: () => commands.executeCommand("tabloom.setup"),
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
        history.configure(options().usageHistory);
      if (e.affectsConfiguration("tabloom.adaptiveControls"))
        adaptive.setControls(options().adaptiveControls);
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
  if (w.onDidChangeActiveTextEditor)
    subscriptions.push(w.onDidChangeActiveTextEditor(() => panel?.update()));
  if (ws.onDidChangeWorkspaceFolders)
    subscriptions.push(ws.onDidChangeWorkspaceFolders(() => panel?.update()));
  if (ws.onDidGrantWorkspaceTrust)
    subscriptions.push(ws.onDidGrantWorkspaceTrust(() => panel?.update()));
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
  const nextModule = require("./next");
  const resolveNextTimeout = (manual) =>
    typeof nextModule.nextEditTimeout === "function"
      ? nextModule.nextEditTimeout(options().timeout, Boolean(manual))
      : Math.max(3, Math.min(options().timeout || 30, manual ? 120 : 12));
  resetNext = nextModule.installNext({
    register,
    subscriptions,
    effects,
    allowed: (doc) =>
      conn.profile &&
      !conn.paused &&
      ws.isTrusted &&
      ["file", "untitled", "vscode-remote"].includes(doc.uri.scheme) &&
      !excluded(doc, options()),
    timeout: (manual) => resolveNextTimeout(manual),
    run: async (ctx, ctrl, onFirst, timeoutSec) => {
      const opt = options();
      const editOptions = {
        ...opt,
        maxTokens: config().get("commentTokens"),
        timeout: timeoutSec ?? resolveNextTimeout(false),
        onFirst,
      };
      return run(nextEditProfile(conn.profile), editOptions, ctx, ctrl);
    },
    auto: () => options().autoNext,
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
    adaptive,
  });
  const { provider, triggers } = completion;
  subscriptions.push(
    v.languages.registerInlineCompletionItemProvider(
      ["file", "untitled", "vscode-remote"].map((scheme) => ({ scheme })),
      provider,
    ),
  );
  await conn.reload();
  await migrateUpgrade(conn.hadStored);
  triggers.schedule(w.activeTextEditor, true);
}
function deactivate() {
  return conflicts?.shutdown();
}
module.exports = { activate, deactivate };
