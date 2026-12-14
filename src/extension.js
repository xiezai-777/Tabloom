"use strict";
const v = require("vscode");
const { isFim } = require("./modes");
const { endpoint } = require("./api");
const { window: w, workspace: ws, commands } = v;
const names = {
  responses: "OpenAI Responses",
  chat: "OpenAI Chat Completions",
  messages: "Anthropic Messages",
  ollama: "Ollama",
};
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

  const {measurements,nextEditProfile}=require("./services");
  const metrics=measurements();
  const {learn}=require("./adapt");
  const requests=require("./requests").connectionRequests();
  const conn=require("./connections").connections(v,context,requests,{
    reset,names, refresh:()=>conflicts.refresh(),removed:()=>{metrics.clear();panel.update("init")}
  });
  const {save,select,remove}=conn;
  let panel,resetNext;
  const {randomUUID}=require("node:crypto"),{listModels}=require("./services");
  const memory=require("./cache").completionCache(v,subscriptions,conn,excluded,run);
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
  conflicts = require("./conflicts").createConflicts(
    v,
    globalState,
    () => !!conn.profile && !conn.paused && ws.isTrusted && config().get("auto"),
    () => panel?.update(),
  );
  const { visuals, latencyColor } = require("./visual");
  const effects = visuals(v, subscriptions);
  let failure="";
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
    const stat = conn.profile && metrics.get(conn.profile);
    const title = !conn.profile
      ? "配置"
      : conn.paused
        ? "暂停"
        : failure
          ? "请求失败"
          : (isFim(conn.profile) ? "FIM" : "Chat") +
            " · " +
            conn.profile.name.slice(0, 17) +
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
    status.tooltip = conn.profile
      ? [
          (isFim(conn.profile) ? "FIM" : names[conn.profile.protocol]) +
            " · " +
            conn.profile.model,
          ...metrics.compare(),
          "本次会话最近 " +
            stat.count +
            " 次 · 平均 " +
            (stat.avg ?? "—") +
            " ms · P95 " +
            (stat.p95 ?? "—") +
            " ms",
          stat.recent?.model && stat.recent.model !== conn.profile.model
            ? "最近使用 " + stat.recent.model
            : "",
          failure,
        ]
          .filter(Boolean)
          .join("\n")
      : "点击配置连接";
    status.show();
    if (effects.enabled && !conn.paused && !failure && stat?.last != null) {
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
    completion.clear();
    failure = "";
    resetNext?.();
    render();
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
    state: () => conn.state,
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
    if (!conn.state.profiles.length) return panel.open();
    const x = await w.showQuickPick(
      conn.state.profiles.map((p) => ({
        label: (p.id === conn.state.active ? "$(check) " : "") + p.name,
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
    const p = conn.profile;
    if (!p) return panel.open();
    const ctrl = new AbortController();
    const ids = await requests.run(p.id, ctrl, () =>
      listModels(p, ctrl.signal, options().timeout),
    );
    if (conn.profile !== p) return;
    const id = await w.showQuickPick(ids, {
      title: "选择 " + p.name + " 的模型",
    });
    if (id && conn.profile === p) await save({ ...p, model: id }, true);
  });
  register("trigger", async () => {
    if (!conn.profile) return panel.open();
    if (conn.paused)
      return w.showInformationMessage("Tabloom 已暂停，请在状态栏恢复补全");
    return commands.executeCommand("editor.action.inlineSuggest.trigger");
  });
  register("setup", async () => {
    const next = await setup(conn.profile);
    if (next) {
      const same =
        conn.profile?.url === next.url && conn.profile.protocol === next.protocol;
      await save(
        {
          ...(same ? conn.profile : {}),
          ...next,
          name: same ? conn.profile.name : new URL(next.url).host,
          id: same ? conn.profile.id : randomUUID(),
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
      await conn.clear();
    }
  });
  register("toggle", async () => {
    if (!conn.profile) return panel.open();
    await conn.toggle();
  });
  register("test", () => test(conn.profile));
  register("menu", async () => {
    if (!conn.profile) return panel.open();
    const item = await w.showQuickPick(
      [
        {
          label: "$(dashboard) 供应商、模型和延迟统计",
          description: conn.profile.name,
          id: "panel",
        },
        { label: "$(arrow-swap) 切换供应商", id: "switch" },
        { label: "$(list-selection) 刷新并选择模型", id: "models" },
        { label: "$(pulse) 测试当前连接", id: "test" },
        { label: "$(lightbulb) 预测下一处编辑", id: "next" },
        {
          label: conn.paused ? "$(play) 恢复补全" : "$(debug-pause) 暂停补全",
          id: "toggle",
        },
        { label: "$(settings-gear) 更多设置", id: "settings" },
      ],
      { title: failure || conn.profile.model },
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
      conn.profile &&
      !conn.paused &&
      ws.isTrusted &&
      ["file", "untitled", "vscode-remote"].includes(doc.uri.scheme) &&
      !excluded(doc, options()),
    run: async (ctx, ctrl, onFirst) => {
      const editOptions = { ...options(), timeout: 3, onFirst };
      return run(nextEditProfile(conn.profile), editOptions, ctx, ctrl);
    },
    auto: () => config().get("autoNext"),
    notify: (msg) => {
      failure = msg;
      render();
    },
  });
  const completion=require("./scheduler").scheduler(v,subscriptions,{conn,memory,options,config,excluded,run,effects,learning,acceptance,ui:{set failure(value){failure=value}},waiting,render});
  const {provider,triggers}=completion;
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
