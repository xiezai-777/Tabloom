"use strict";
const v = require("vscode");
const { recentCompletions, streamingProvider } = require("./inline");
const { isFim, addressMode } = require("./modes");
const { tune } = require("./latency");
const { endpoint } = require("./api");
const { window: w, workspace: ws, commands } = v;
const names = {
  responses: "OpenAI Responses",
  chat: "OpenAI Chat Completions",
  messages: "Anthropic Messages",
  ollama: "Ollama",
};
const storage = "tabloom.connection.v1";
const config = () => ws.getConfiguration("tabloom");
function options() {
  const c = config();
  const settings = Object.fromEntries(
    [
      "prefix",
      "suffix",
      "delay",
      "maxLines",
      "maxTokens",
      "stream",
      "timeout",
      "legacyTokens",
      "excludedLanguages",
      "auto",
      "autoNext",
      "adaptive",
      "crossFile",
      "incremental",
      "smartTrigger",
      "style",
      "commentCode",
      "completeComments",
      "diagnostics",
      "prefetch",
      "candidates",
      "commentLines",
      "systemPrompt",
    ].map((k) => [k, c.get(k)]),
  );
  settings.prefix = Math.min(settings.prefix, 4000);
  settings.suffix = Math.min(settings.suffix, 1000);
  return settings;
}
function excluded(doc, opt) {
  if (
    opt.excludedLanguages.includes(doc.languageId) ||
    doc.uri?.scheme === "vscode-userdata"
  )
    return true;
  return [doc.fileName, doc.uri?.path].some((value) => {
    const path = (value || "").replace(/\\/g, "/").replace(/\/{2,}/g, "/");
    return (
      /(?:^|\/)(?:\.env[^/]*|\.npmrc|\.netrc|credentials\.json|id_rsa[^/]*|id_(?:ed25519|ecdsa|dsa)|[^/]*\.(?:pem|p12|pfx|key)|\.git\/config|\.aws\/credentials|\.ssh\/.*)$/i.test(
        path,
      ) ||
      /(?:^|\/)(?:User\/(?:profiles\/[^/]+\/)?|Machine\/|\.vscode\/)settings\.json$/i.test(
        path,
      ) ||
      /^settings\.json$/i.test(path)
    );
  });
}
async function setup(old) {
  const pick = await w.showQuickPick(
    [
      { id: "fim", label: "FIM · Completions" },
      ...Object.entries(names).map(([id, label]) => ({ id, label })),
    ],
    { title: "1/5 · 选择补全协议" },
  );
  if (!pick) return;
  const fim = pick.id === "fim";
  const protocol = fim ? "chat" : pick.id;
  const input = (title, value, prompt, extra = {}) =>
    w.showInputBox({ title, value, prompt, ignoreFocusOut: true, ...extra });
  const address = await input(
    "2/5 · 请求地址",
    old?.protocol === protocol && isFim(old) === fim
      ? old.url
      : protocol === "ollama"
        ? "http://127.0.0.1:11434"
        : "",
    fim
      ? "填写 FIM 基础地址或 /completions 完整地址。"
      : "完整 URL 或以 /v1 结尾的基础地址。请勿在 URL 中填写密钥。",
    {
      validateInput: (s) => {
        try {
          if (fim)
            require("./services").urls({ base: s, protocol, mode: "fim" });
          else endpoint(s, protocol);
        } catch {
          return "请输入有效的 HTTPS 或本机 HTTP 地址";
        }
      },
    },
  );
  if (!address) return;
  const fimUrls =
    fim && require("./services").urls({ base: address, protocol, mode: "fim" });
  const url = fim ? fimUrls.url : endpoint(address, protocol);
  const model = await input(
    "3/5 · 模型 ID",
    old?.model || "",
    "填写供应商提供的准确模型名称",
    { validateInput: (s) => (s.trim() ? null : "请输入模型 ID") },
  );
  if (!model) return;
  const auth = await w.showQuickPick(
    protocol === "ollama"
      ? ["无认证", "Bearer", "x-api-key"]
      : protocol === "messages"
        ? ["x-api-key", "Bearer", "无认证"]
        : ["Bearer", "x-api-key", "无认证"],
    { title: "4/5 · 认证方式" },
  );
  if (!auth) return;
  let key = "";
  if (auth !== "无认证") {
    const keep =
      old &&
      new URL(old.url).origin === new URL(url).origin &&
      old.protocol === protocol &&
      old.auth === auth &&
      old.key;
    const value = await input(
      "5/5 · API Key",
      "",
      keep
        ? "留空沿用此地址的密钥，或输入新密钥"
        : "仅填密钥，不含 Bearer 前缀",
      {
        password: true,
        validateInput: (s) => (keep || s.trim() ? null : "请输入密钥"),
      },
    );
    if (value === undefined) return;
    key = value.trim() || keep;
  }
  const ok = await w.showWarningMessage(
    "启用 " + model.trim() + "？",
    {
      modal: true,
      detail:
        "补全时会向 " +
        url +
        " 发送光标附近代码，可能产生费用。请确认地址可信。",
    },
    "保存并启用",
  );
  if (ok)
    return {
      url,
      protocol,
      model: model.trim(),
      auth,
      key,
      mode: fim ? "fim" : "chat",
      fim,
      ...(fim
        ? {
            base: address.trim(),
            addressMode: "base",
            modelsUrl: fimUrls.modelsUrl,
          }
        : {}),
    };
}
let conflicts;
async function activate(context) {
  const { secrets, globalState, subscriptions } = context;
  const { randomUUID } = require("node:crypto");
  const { measurements, listModels } = require("./services");
  const metrics = measurements();
  const recent = recentCompletions();
  let provider;
  const { learn, snippets } = require("./adapt");
  const learning = learn(globalState);
  const acceptance = new Map();
  const forget = async () => {
    acceptance.clear();
    await learning.clear();
    reset();
  };
  registerLearning();
  function registerLearning() {
    subscriptions.push(
      commands.registerCommand("tabloom.accepted", (id) => {
        const a = acceptance.get(id);
        if (!a || !config().get("adaptive")) return;
        acceptance.delete(id);
        return learning.accepted(a.language, a.group);
      }),
    );
  }
  const empty = () => ({ profiles: [], active: null });
  function decode(raw) {
    if (raw == null) return empty();
    const x = JSON.parse(raw);
    const result = Array.isArray(x?.profiles)
      ? x
      : {
          profiles: [{ ...x, id: "legacy", name: new URL(x.url).host }],
          active: "legacy",
        };
    for (const p of result.profiles) {
      if (
        !p?.id ||
        typeof p.name !== "string" ||
        typeof p.model !== "string" ||
        !Object.hasOwn(names, p.protocol)
      )
        throw Error("invalid profile");
      endpoint(p.url, p.protocol);
      if (p.base) new URL(p.base);
    }
    return result;
  }
  async function readConnections() {
    let raw;
    try {
      raw = await secrets.get(storage);
    } catch {
      void w.showErrorMessage("无法读取连接数据，请检查密钥存储");
      return empty();
    }
    try {
      return decode(raw);
    } catch {
      void w
        .showWarningMessage("连接数据损坏，已重置", "清除")
        .then(async (choice) => {
          if (choice === "清除" && (await secrets.get(storage)) === raw)
            await secrets.delete(storage);
        })
        .catch(() => w.showErrorMessage("无法清除损坏的连接数据"));
      return empty();
    }
  }
  let state = empty(),
    profile;
  let paused = globalState.get("paused", false),
    running,
    failure = "",
    cache,
    panel,
    resetNext,
    speculative;
  conflicts = require("./conflicts").createConflicts(
    v,
    globalState,
    () => !!profile && !paused && ws.isTrusted && config().get("auto"),
    () => panel?.update(),
  );
  const requests = require("./requests").connectionRequests();
  const { visuals, latencyColor } = require("./visual");
  const effects = visuals(v, subscriptions);
  const latency = w.createStatusBarItem(v.StatusBarAlignment.Right, 51.5);
  latency.command = "tabloom.menu";
  let busy = false;
  function waiting(signal) {
    if (!effects.enabled || signal.aborted) return;
    const timer = setTimeout(() => {
      busy = signal;
      render();
    }, 150);
    function stop() {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      if (busy === signal) {
        busy = false;
        render();
      }
    }
    signal.addEventListener("abort", stop, { once: true });
    return stop;
  }
  const status = w.createStatusBarItem(v.StatusBarAlignment.Right, 51);
  status.command = "tabloom.menu";
  function render() {
    const stat = profile && metrics.get(profile);
    const title = !profile
      ? "配置"
      : paused
        ? "暂停"
        : failure
          ? "请求失败"
          : (isFim(profile) ? "FIM" : "Chat") +
            " · " +
            profile.name.slice(0, 17) +
            (!effects.enabled && stat.last != null
              ? " · " + stat.last + " ms"
              : "");
    status.text =
      (failure
        ? "$(warning)"
        : busy && effects.enabled
          ? effects.motion
            ? "$(loading~spin)"
            : "$(loading)"
          : "$(code)") +
      " Tabloom " +
      title;
    status.tooltip = profile
      ? [
          (isFim(profile) ? "FIM" : names[profile.protocol]) +
            " · " +
            profile.model,
          ...metrics.compare(),
          "本次会话最近 " +
            stat.count +
            " 次 · 平均 " +
            (stat.avg ?? "—") +
            " ms · P95 " +
            (stat.p95 ?? "—") +
            " ms",
          stat.recent?.model && stat.recent.model !== profile.model
            ? "最近使用 " + stat.recent.model
            : "",
          failure,
        ]
          .filter(Boolean)
          .join("\n")
      : "点击配置连接";
    status.show();
    if (effects.enabled && !paused && !failure && stat?.last != null) {
      latency.text = String(stat.last).padStart(5, "\u2007") + " ms";
      latency.color = new v.ThemeColor(latencyColor(stat.last));
      // Keep a readable text equivalent even on low-contrast status bars.
      latency.tooltip =
        stat.last +
        " ms · " +
        (stat.last > 1500 ? "较慢" : stat.last >= 800 ? "中等" : "较快") +
        "\n" +
        status.tooltip;
      latency.show();
    } else latency.hide();
  }
  function reset() {
    triggers.clear();
    provider?.cancel();
    recent.clear();
    stopAhead();
    running?.abort();
    running = undefined;
    cache = undefined;
    failure = "";
    resetNext?.();
    render();
    panel?.update();
  }
  function load(next) {
    for (const old of state.profiles) {
      const updated = next.profiles.find((p) => p.id === old.id);
      if (
        !updated ||
        updated.key !== old.key ||
        updated.url !== old.url ||
        updated.modelsUrl !== old.modelsUrl
      )
        requests.abort(old.id);
    }
    state = next;
    profile = state.profiles.find((p) => p.id === state.active);
    reset();
    return conflicts.refresh();
  }
  async function persist(profiles, active) {
    const next = { profiles, active };
    const removed = state.profiles
      .filter((old) => !profiles.some((p) => p.id === old.id))
      .map((p) => p.id);
    await requests.removing(removed, async () => {
      if (removed.includes(profile?.id)) reset();
      if (profiles.length) await secrets.store(storage, JSON.stringify(next));
      else await secrets.delete(storage);
      await load(next);
    });
  }
  async function save(p, approved = false) {
    if (
      !approved &&
      !(await w.showWarningMessage(
        "保存并启用 " + p.model + "？",
        {
          modal: true,
          detail:
            "补全将向 " +
            p.url +
            " 发送光标附近代码，可能产生费用。" +
            (p.modelsUrl ? "\n模型列表请求将发往 " + p.modelsUrl + "。" : "") +
            "\n请确认地址可信。",
        },
        "保存并启用",
      ))
    )
      return false;
    const list = state.profiles.filter((x) => x.id !== p.id);
    await persist([...list, p], p.id);
    paused = false;
    await globalState.update("paused", false);
    await conflicts.refresh();
    reset();
    return true;
  }
  async function select(id) {
    if (!state.profiles.some((x) => x.id === id)) return;
    await persist(state.profiles, id);
    await commands.executeCommand("editor.action.inlineSuggest.hide");
  }
  async function remove(p) {
    if (
      !(await w.showWarningMessage(
        "删除连接 " + p.name + " 和对应密钥？",
        { modal: true },
        "删除",
      ))
    )
      return;
    metrics.clear();
    await persist(
      state.profiles.filter((x) => x.id !== p.id),
      p.id === state.active ? null : state.active,
    );
    panel.update("init");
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
      render();
      panel?.update();
    }
  }
  async function test(p) {
    if (!p) return panel.open();
    const ctrl = new AbortController();

    const start = Date.now();
    try {
      const result = await run(
        p,
        options(),
        {
          language: "javascript",
          prefix: "function add(a, b) {\n  return ",
          suffix: ";\n}",
        },
        ctrl,
      );
      if (!result) throw Error("没有收到建议，请检查模型或 token 预算");
      failure = "";
      render();
      w.showInformationMessage(
        p.name + " · " + (Date.now() - start) + " ms · " + result.slice(0, 80),
      );
      return true;
    } catch (e) {
      if (!ctrl.signal.aborted || e.name !== "AbortError") throw e;
    }
  }
  async function prefs(values) {
    const props =
      require("../package.json").contributes.configuration.properties;
    for (const [k, value] of Object.entries(values)) {
      const prop = props["tabloom." + k];
      if (k === "systemPrompt" && value?.length > 4000)
        throw Error("提示词最多 4000 字符");
      if (!prop || !["integer", "boolean", "string"].includes(prop.type))
        throw Error("不支持此设置");
      if (
        prop.type === "integer"
          ? !Number.isInteger(value) ||
            value < prop.minimum ||
            value > prop.maximum
          : typeof value !== prop.type ||
            (prop.enum && !prop.enum.includes(value))
      )
        throw Error("请检查设置 " + k);
    }
    for (const [k, value] of Object.entries(values))
      if (config().get(k) !== value)
        await config().update(k, value, v.ConfigurationTarget.Global);
  }
  panel = require("./panel").dashboard({
    conflicts,
    requests,
    state: () => state,
    stats: metrics.get,
    effects,
    host:
      context.extension?.extensionKind === v.ExtensionKind?.Workspace &&
      (v.env?.remoteName || (v.env?.uiKind && v.env.uiKind === v.UIKind?.Web))
        ? "远程工作区 · localhost 指向服务器"
        : "",
    options,
    prefs,
    forget,
    save,
    remove,
    select,
    test,
  });
  subscriptions.push(
    status,
    latency,
    requests,
    panel,
    {
      dispose: () => {
        stopAhead();
        running?.abort();
        resetNext?.();
      },
    },
    ws.onDidChangeConfiguration((e) => {
      const visual = e.affectsConfiguration("tabloom.visualEffects");
      if (visual || e.affectsConfiguration("workbench.reduceMotion")) {
        effects.configure();
        resetNext?.redraw?.();
        render();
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
    secrets.onDidChange(async (e) => {
      if (e.key === storage) await load(await readConnections());
    }),
  );
  if (v.extensions)
    subscriptions.push(v.extensions.onDidChange(conflicts.refresh));
  for (const action of [
    "acceptNextLine",
    "acceptNextWord",
    "showNext",
    "showPrevious",
  ])
    register(action, () =>
      commands.executeCommand("editor.action.inlineSuggest." + action),
    );
  register("forget", forget);
  register("inspectStyle", async () => {
    const doc = w.activeTextEditor?.document,
      opt = options();
    if (
      !doc ||
      !ws.isTrusted ||
      excluded(doc, opt) ||
      !["file", "vscode-remote", "untitled"].includes(doc.uri.scheme)
    )
      return w.showInformationMessage("请打开允许补全的代码文件");
    const style = smart.projectStyle(v, doc, (d) => excluded(d, opt));
    const labels = {
      indent: "缩进",
      openBrace: "左花括号",
      naming: "命名",
      quotes: "引号",
      semicolons: "分号",
    };
    const text = {
      tabs: "制表符",
      "same line": "同行",
      "next line": "另起一行",
      single: "单引号",
      double: "双引号",
      use: "保留",
      omit: "省略",
    };
    const result = Object.entries(style).map(
      ([k, x]) =>
        labels[k] + "　" + (text[x] || x.replace(" spaces", " 个空格")),
    );
    return w.showInformationMessage("项目风格 · " + doc.languageId, {
      modal: true,
      detail:
        (result.join("\n") || "暂无足够样本") +
        "\n\n仅在本机分析当前文件与已打开的同语言文件。",
    });
  });
  register("panel", panel.open);
  register("stats", panel.open);
  register("switch", async () => {
    if (!state.profiles.length) return panel.open();
    const x = await w.showQuickPick(
      state.profiles.map((p) => ({
        label: (p.id === state.active ? "$(check) " : "") + p.name,
        description: p.model,
        detail:
          (isFim(p) ? "FIM" : names[p.protocol]) + " · " + new URL(p.url).host,
        id: p.id,
      })),
      { title: "切换连接", matchOnDescription: true },
    );
    if (x) await select(x.id);
  });
  register("models", async () => {
    const p = profile;
    if (!p) return panel.open();
    const ctrl = new AbortController();
    const ids = await requests.run(p.id, ctrl, () =>
      listModels(p, ctrl.signal, options().timeout),
    );
    if (profile !== p) return;
    const id = await w.showQuickPick(ids, {
      title: "选择 " + p.name + " 的模型",
    });
    if (id && profile === p) await save({ ...p, model: id }, true);
  });
  register("trigger", async () => {
    if (!profile) return panel.open();
    if (paused)
      return w.showInformationMessage("Tabloom 已暂停，请在状态栏恢复补全");
    return commands.executeCommand("editor.action.inlineSuggest.trigger");
  });
  register("setup", async () => {
    const next = await setup(profile);
    if (next) {
      const same =
        profile?.url === next.url && profile.protocol === next.protocol;
      await save(
        {
          ...(same ? profile : {}),
          ...next,
          name: same ? profile.name : new URL(next.url).host,
          id: same ? profile.id : randomUUID(),
        },
        true,
      );
    }
  });
  register("clear", async () => {
    if (
      await w.showWarningMessage(
        "删除所有连接及密钥？",
        { modal: true },
        "删除",
      )
    ) {
      metrics.clear();
      await persist([], null);
      panel.update("init");
    }
  });
  register("toggle", async () => {
    if (!profile) return panel.open();
    paused = !paused;
    reset();
    await globalState.update("paused", paused);
    await conflicts.refresh();
    await commands.executeCommand("editor.action.inlineSuggest.hide");
  });
  register("test", () => test(profile));
  register("menu", async () => {
    if (!profile) return panel.open();
    const item = await w.showQuickPick(
      [
        {
          label: "$(dashboard) 供应商、模型和延迟统计",
          description: profile.name,
          id: "panel",
        },
        { label: "$(arrow-swap) 切换供应商", id: "switch" },
        { label: "$(list-selection) 刷新并选择模型", id: "models" },
        { label: "$(pulse) 测试当前连接", id: "test" },
        { label: "$(lightbulb) 预测下一处编辑", id: "next" },
        {
          label: paused ? "$(play) 恢复补全" : "$(debug-pause) 暂停补全",
          id: "toggle",
        },
        { label: "$(settings-gear) 更多设置", id: "settings" },
      ],
      { title: failure || profile.model },
    );
    if (item?.id === "settings")
      return commands.executeCommand(
        "workbench.action.openSettings",
        "@ext:" + context.extension.id,
      );
    if (item) return commands.executeCommand("tabloom." + item.id);
  });
  resetNext = require("./next").installNext({
    register,
    subscriptions,
    effects,
    allowed: (doc) =>
      profile &&
      !paused &&
      ws.isTrusted &&
      ["file", "untitled", "vscode-remote"].includes(doc.uri.scheme) &&
      !excluded(doc, options()),
    run: async (ctx, ctrl, onFirst) => {
      const editOptions = { ...options(), timeout: 3, onFirst };
      if (!isFim(profile) || profile.protocol !== "chat")
        return run(profile, editOptions, ctx, ctrl);
      // Next edit predicts JSON, which requires an instruction-capable endpoint.
      if (addressMode(profile) === "exact" && profile.fim !== "prefix")
        throw Error("下一处编辑需要 Chat 端点，请切换 Chat 模式");
      const chat = { ...profile, mode: "chat", fim: false };
      if (addressMode(chat) !== "exact")
        chat.url = require("./services").urls(chat).url;
      return run(chat, editOptions, ctx, ctrl);
    },
    auto: () => config().get("autoNext"),
    notify: (msg) => {
      failure = msg;
      render();
    },
  });
  const smart = require("./smart");

  function stopAhead() {
    if (!speculative) return;
    clearTimeout(speculative.timer);
    speculative.ctrl.abort();
    speculative = undefined;
  }
  function prefetch(entry, p, opt, input) {
    if (
      !opt.prefetch ||
      !opt.auto ||
      opt.commentMode ||
      !entry.texts[0] ||
      (opt.diagnostics && input.diagnostics?.length)
    )
      return;
    stopAhead();
    const tail = entry.texts[0].replace(
      /\n/g,
      entry.doc.eol === 2 ? "\r\n" : "\n",
    );
    const target = (speculative = {
      ...entry,
      feedback: undefined,
      ctrl: new AbortController(),
      texts: [],
      offset: entry.offset + tail.length,
      prefix: (entry.prefix + tail).slice(-opt.prefix),
    });
    target.timer = setTimeout(async () => {
      if (
        target !== speculative ||
        entry.doc.isClosed ||
        excluded(entry.doc, opt) ||
        entry.doc.version !== entry.version ||
        w.activeTextEditor?.document !== entry.doc ||
        (w.activeTextEditor.selection &&
          entry.doc.offsetAt(w.activeTextEditor.selection.active) !==
            entry.offset) ||
        profile !== p ||
        paused ||
        !ws.isTrusted
      )
        return;
      try {
        if (
          require("./cursor").cursorKind(target.prefix, entry.language) !==
          "code"
        )
          return;
        const result = await run(
          p,
          opt,
          { ...input, prefix: target.prefix },
          target.ctrl,
        );
        if (target === speculative && result) target.texts = [result];
      } catch {
        /* An unused speculative result should not interrupt editing. */
      }
    }, 450);
  }
  if (ws.onDidChangeTextDocument)
    subscriptions.push(
      ws.onDidChangeTextDocument(({ document }) => {
        if (speculative?.doc === document && !speculative.texts.length)
          stopAhead();
      }),
    );
  if (ws.onDidCloseTextDocument)
    subscriptions.push(
      ws.onDidCloseTextDocument((doc) => {
        recent.close(doc);
        if (cache?.doc === doc) cache = undefined;
        if (speculative?.doc === doc) stopAhead();
      }),
    );
  function eligible(doc, auto = true) {
    const reason = !profile
      ? "尚未配置连接"
      : paused
        ? "已暂停"
        : !ws.isTrusted
          ? "工作区未受信任"
          : auto && !config().get("auto")
            ? "已关闭自动补全"
            : doc.uri &&
                !["file", "untitled", "vscode-remote"].includes(doc.uri.scheme)
              ? "不支持此文档类型"
              : excluded(doc, options())
                ? "语言或文件已排除"
                : "";
    if (reason) triggers.log("跳过：" + reason);
    return !reason;
  }
  const triggers = require("./trigger").triggers(
    v,
    subscriptions,
    eligible,
    () => config().get("delay"),
  );
  provider = streamingProvider(
    v,
    subscriptions,
    async (doc, pos, ctx, controller, emit, timing) => {
      const auto = timing.auto;
      if (!eligible(doc, auto) || controller.signal.aborted) return [];
      let opt = options();
      const offset = doc.offsetAt(pos),
        version = doc.version;
      const prefix = doc.getText(
        new v.Range(doc.positionAt(Math.max(0, offset - opt.prefix)), pos),
      );
      const suffix = doc.getText(
        new v.Range(pos, doc.positionAt(offset + opt.suffix)),
      );
      if (!prefix.trim() && !suffix.trim()) {
        triggers.log("跳过：光标附近为空");
        return [];
      }
      const kind = require("./cursor").cursorKind(prefix, doc.languageId);
      if (kind === "string" || (kind === "comment" && !opt.completeComments)) {
        triggers.log(
          kind === "string" ? "跳过：字符串内" : "跳过：注释补全已关闭",
        );
        return [];
      }
      opt.commentText = kind === "comment";
      opt.commentMode =
        !opt.commentText && smart.commentAbove(prefix, doc.languageId);
      if (opt.commentMode && !opt.commentCode) {
        triggers.log("跳过：注释生成代码已关闭");
        return [];
      }
      if (opt.commentText) {
        opt.maxLines = 1;
        opt.prefetch = false;
        opt.crossFile = false;
      }
      opt = tune(profile, opt, auto);
      const fast = !!opt.fast;
      running?.abort();
      const p = profile;
      running = controller;
      let stopWaiting;

      const stale = () =>
        controller.signal.aborted ||
        doc.version !== version ||
        doc.isClosed ||
        p !== profile;
      try {
        const key = kind + recent.key(doc, fast, prefix, suffix);
        const hit = recent.get(key);
        if (hit)
          cache = {
            kind,
            ...hit,
            doc,
            version,
            offset,
            prefix,
            suffix,
            fast,
            language: doc.languageId,
            time: Date.now(),
          };
        const cached = smart.reuse(
          cache?.fast === fast && cache.kind === kind ? cache : undefined,
          doc,
          version,
          offset,
          prefix,
          suffix,
          opt.prefix,
          opt.incremental,
        );
        let texts = cached,
          feedback = cached ? cache.feedback : undefined;
        const ahead = speculative;
        const match =
          ahead &&
          ahead.kind === kind &&
          ahead.fast === fast &&
          ahead.doc === doc &&
          ahead.offset === offset &&
          ahead.prefix === prefix &&
          ahead.suffix === suffix &&
          ahead.language === doc.languageId &&
          Date.now() - ahead.time < 15000;
        if (!cached && !match) stopAhead();
        if (match && ahead.texts.length) {
          texts = ahead.texts;
          feedback = undefined;
          stopAhead();
          cache = {
            kind,
            fast,
            doc,
            language: doc.languageId,
            version,
            offset,
            prefix,
            suffix,
            texts,
            time: Date.now(),
          };
        }
        const count = auto ? 1 : opt.candidates;
        if (!texts && auto && opt.smartTrigger && !match) {
          const reason = smart.suppression(
            prefix,
            suffix,
            opt.commentMode,
            doc.languageId,
            timing.opened,
          );
          if (reason) {
            triggers.log("跳过：" + reason);
            return [];
          }
        }
        if (!texts || (!auto && texts.length < count && !cache?.expanded)) {
          if (auto)
            await require("node:timers/promises").setTimeout(
              Math.max(0, opt.delay - (timing.elapsed || 0)),
              undefined,
              { signal: controller.signal },
            );
          if (stale()) return [];
          if (match && speculative === ahead && ahead.texts.length) {
            texts = ahead.texts;
            stopAhead();
            cache = {
              kind,
              fast,
              doc,
              language: doc.languageId,
              version,
              offset,
              prefix,
              suffix,
              texts,
              time: Date.now(),
            };
          } else {
            stopAhead();
            failure = "";
            render();
            triggers.log((auto ? "自动" : "手动") + "请求 · " + doc.languageId);
            const input = { language: doc.languageId, prefix, suffix };
            if (!isFim(p)) {
              if (opt.crossFile) {
                const related = snippets(
                  doc,
                  ws.textDocuments,
                  (uri) => ws.getWorkspaceFolder(uri),
                  (d) => excluded(d, opt),
                  prefix,
                  suffix,
                );
                if (related.length) input.related = related;
              }
              if (opt.style) {
                const style = smart.projectStyle(v, doc, (d) =>
                  excluded(d, opt),
                );
                if (Object.keys(style).length) input.style = style;
              }
              if (opt.diagnostics) {
                const issues = smart.diagnostics(v, doc, pos);
                if (issues.length) input.diagnostics = issues;
              }
            }
            if (opt.commentMode) opt.maxLines = opt.commentLines;
            else if (opt.adaptive && auto && opt.maxLines > 1) {
              const choice = learning.choose(doc.languageId, opt.maxLines);
              feedback = { language: doc.languageId, group: choice.group };
              opt.maxLines = choice.maxLines;
            }
            stopWaiting = waiting(controller.signal);
            texts = await smart.generate(
              count,
              texts || [],
              async (variant) => {
                const child = new AbortController(),
                  cancel = () => child.abort();
                controller.signal.addEventListener("abort", cancel, {
                  once: true,
                });
                try {
                  return await run(
                    p,
                    {
                      ...opt,
                      variant,
                      onFirst: stopWaiting,
                      onPartial: variant === 0 && opt.stream ? emit : undefined,
                    },
                    input,
                    child,
                  );
                } finally {
                  controller.signal.removeEventListener("abort", cancel);
                }
              },
            );
            if (stale() || !texts.length) return [];
            cache = {
              kind,
              fast,
              doc,
              language: doc.languageId,
              version,
              offset,
              prefix,
              suffix,
              texts,
              feedback,
              time: Date.now(),
              expanded: !auto,
            };
            if (auto) prefetch(cache, p, opt, input);
          }
        }
        if (stale() || !texts?.length) return [];
        failure = "";
        if (feedback && !feedback.id) {
          feedback.id = randomUUID();
          if (acceptance.size >= 100)
            acceptance.delete(acceptance.keys().next().value);
          acceptance.set(feedback.id, feedback);
          void learning.shown(feedback.language, feedback.group);
        }
        recent.put(key, { doc, texts, feedback, expanded: cache?.expanded });
        return texts.map((text) => {
          const item = new v.InlineCompletionItem(text, new v.Range(pos, pos));
          if (feedback)
            item.command = {
              command: "tabloom.accepted",
              title: "记录本地接受次数",
              arguments: [feedback.id],
            };
          return item;
        });
      } catch (e) {
        if (!controller.signal.aborted && running === controller)
          failure = e.message;
        return [];
      } finally {
        if (running === controller) {
          stopWaiting?.();
          running = undefined;
          render();
        }
      }
    },
    triggers,
    effects,
  );
  subscriptions.push(
    v.languages.registerInlineCompletionItemProvider(
      ["file", "untitled", "vscode-remote"].map((scheme) => ({ scheme })),
      provider,
    ),
  );
  await load(await readConnections());
  triggers.schedule(w.activeTextEditor, true);
}
function deactivate() {
  return conflicts?.shutdown();
}
module.exports = { activate, deactivate };
