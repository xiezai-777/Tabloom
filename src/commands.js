"use strict";
const { tr } = require("./locale");
const { isFim } = require("./modes");
const { endpoint } = require("./api");
const { randomUUID } = require("node:crypto");
const { listModels } = require("./services");
const smart = require("./smart");
function commandsFor(
  v,
  context,
  {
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
  },
) {
  const { window: w, commands, workspace: ws } = v;
  const { save, select } = conn;
  async function setup(old) {
    const pick = await w.showQuickPick(
      [
        { id: "fim", label: "FIM · Completions" },
        ...Object.entries(names).map(([id, label]) => ({ id, label })),
      ],
      { title: tr("1/5 · 选择补全协议") },
    );
    if (!pick) return;
    const fim = pick.id === "fim";
    const protocol = fim ? "chat" : pick.id;
    const input = (title, value, prompt, extra = {}) =>
      w.showInputBox({ title, value, prompt, ignoreFocusOut: true, ...extra });
    const address = await input(
      tr("2/5 · 请求地址"),
      old?.protocol === protocol && isFim(old) === fim
        ? old.url
        : protocol === "ollama"
          ? "http://127.0.0.1:11434"
          : "",
      fim
        ? tr("填写 FIM 基础地址或 /completions 完整地址。")
        : tr("完整 URL 或以 /v1 结尾的基础地址。请勿在 URL 中填写密钥。"),
      {
        validateInput: (s) => {
          try {
            if (fim)
              require("./services").urls({ base: s, protocol, mode: "fim" });
            else endpoint(s, protocol);
          } catch {
            return tr("请输入有效的 HTTPS 或本机 HTTP 地址");
          }
        },
      },
    );
    if (!address) return;
    const fimUrls =
      fim &&
      require("./services").urls({ base: address, protocol, mode: "fim" });
    const url = fim ? fimUrls.url : endpoint(address, protocol);
    const model = await input(
      tr("3/5 · 模型 ID"),
      old?.model || "",
      tr("填写供应商提供的准确模型名称"),
      { validateInput: (s) => (s.trim() ? null : tr("请输入模型 ID")) },
    );
    if (!model) return;
    let auth = await w.showQuickPick(
      protocol === "ollama"
        ? [tr("无认证"), "Bearer", "x-api-key"]
        : protocol === "messages"
          ? ["x-api-key", "Bearer", tr("无认证")]
          : ["Bearer", "x-api-key", tr("无认证")],
      { title: tr("4/5 · 认证方式") },
    );
    if (!auth) return;
    let key = "";
    if (auth === tr("无认证")) auth = "无认证";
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
          ? tr("留空沿用此地址的密钥，或输入新密钥")
          : tr("仅填密钥，不含 Bearer 前缀"),
        {
          password: true,
          validateInput: (s) => (keep || s.trim() ? null : tr("请输入密钥")),
        },
      );
      if (value === undefined) return;
      key = value.trim() || keep;
    }
    const ok = await w.showWarningMessage(
      tr("启用 ") + model.trim() + tr("？"),
      {
        modal: true,
        detail:
          tr("补全时会向 ") +
          url +
          tr(" 发送光标附近代码，可能产生费用。请确认地址可信。"),
      },
      tr("保存并启用"),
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
      if (!result) throw Error(tr("没有收到建议，请检查模型或 token 预算"));
      ui.failure = "";
      ui.render();
      w.showInformationMessage(
        p.name + " · " + (Date.now() - start) + " ms · " + result.slice(0, 80),
      );
      return true;
    } catch (e) {
      if (!ctrl.signal.aborted || e.name !== "AbortError") throw e;
    }
  }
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
      return w.showInformationMessage(tr("请打开允许补全的代码文件"));
    const style = smart.projectStyle(v, doc, (d) => excluded(d, opt));
    const labels = {
      indent: tr("缩进"),
      openBrace: tr("左花括号"),
      naming: tr("命名"),
      quotes: tr("引号"),
      semicolons: tr("分号"),
    };
    const text = {
      tabs: tr("制表符"),
      "same line": tr("同行"),
      "next line": tr("另起一行"),
      single: tr("单引号"),
      double: tr("双引号"),
      use: tr("保留"),
      omit: tr("省略"),
    };
    const result = Object.entries(style).map(
      ([k, x]) =>
        labels[k] + "　" + (text[x] || x.replace(" spaces", tr(" 个空格"))),
    );
    return w.showInformationMessage(tr("项目风格 · ") + doc.languageId, {
      modal: true,
      detail:
        (result.join("\n") || tr("暂无足够样本")) +
        tr("\n\n仅在本机分析当前文件与已打开的同语言文件。"),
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
      { title: tr("切换连接"), matchOnDescription: true },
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
      title: tr("选择 ") + p.name + tr(" 的模型"),
    });
    if (id && conn.profile === p) await save({ ...p, model: id }, true);
  });
  register("trigger", async () => {
    if (!conn.profile) return panel.open();
    if (conn.paused)
      return w.showInformationMessage(tr("Tabloom 已暂停，请在状态栏恢复补全"));
    return commands.executeCommand("editor.action.inlineSuggest.trigger");
  });
  register("setup", async () => {
    const next = await setup(conn.profile);
    if (next) {
      const same =
        conn.profile?.url === next.url &&
        conn.profile.protocol === next.protocol;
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
        tr("删除所有连接及密钥？"),
        { modal: true },
        tr("删除"),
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
          label: tr("$(dashboard) 供应商、模型和延迟统计"),
          description: conn.profile.name,
          id: "panel",
        },
        { label: tr("$(arrow-swap) 切换供应商"), id: "switch" },
        { label: tr("$(list-selection) 刷新并选择模型"), id: "models" },
        { label: tr("$(pulse) 测试当前连接"), id: "test" },
        { label: tr("$(lightbulb) 预测下一处编辑"), id: "next" },
        {
          label: conn.paused
            ? tr("$(play) 恢复补全")
            : tr("$(debug-pause) 暂停补全"),
          id: "toggle",
        },
        { label: tr("$(settings-gear) 更多设置"), id: "settings" },
      ],
      { title: ui.failure || conn.profile.model },
    );
    if (item?.id === "settings")
      return commands.executeCommand(
        "workbench.action.openSettings",
        "@ext:" + context.extension.id,
      );
    if (item) return commands.executeCommand("tabloom." + item.id);
  });
  return { test };
}

module.exports = { commandsFor };
