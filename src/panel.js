"use strict";
const { tr } = require("./locale");
const v = require("vscode");
const fs = require("node:fs"),
  path = require("node:path"),
  crypto = require("node:crypto");
const {
  profileOf,
  publicInfo,
  listModels,
  modelEndpoint,
} = require("./services");
function dashboard(api) {
  let page, fetching, speed;
  function update(reason = "update") {
    if (!page) return;
    const { profiles, active } = api.state();
    page.webview.postMessage({
      type: reason,
      active,
      host: api.host,
      effects: api.effects?.enabled,
      motion: api.effects?.motion,
      profiles: profiles.map((p) => ({
        ...publicInfo(p),
        stats: api.stats(p),
      })),
      prefs: api.options(),
      conflicts: api.conflicts.info(),
      defaultPrompt: require("./smart").DEFAULT_PROMPT,
    });
  }
  function open() {
    if (page) {
      page.reveal();
      return;
    }
    page = v.window.createWebviewPanel(
      "tabloom.dashboard",
      tr("Tabloom · 补全设置"),
      v.ViewColumn.Active,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [],
      },
    );
    const trusted = new Set();
    let pending;
    const target = (p) =>
      JSON.stringify([p.url, modelEndpoint(p), p.auth, p.protocol]);
    const panel = page,
      nonce = crypto.randomBytes(18).toString("hex");
    const read = (file) =>
      fs.readFileSync(path.join(__dirname, "..", "media", file), "utf8");
    page.onDidDispose(() => {
      page = undefined;
      speed?.abort();
      fetching?.abort();
    });
    page.webview.onDidReceiveMessage(async (msg) => {
      const { profiles } = api.state();
      const old = profiles.find((p) => p.id === msg.id);
      const send = (type, extra = {}) =>
        panel.webview.postMessage({ type, seq: msg.seq, ...extra });
      try {
        switch (msg.type) {
          case "copilotLink":
            try {
              await api.conflicts.setLinked(msg.data);
            } finally {
              update();
            }
            return;
          case "clearHistory":
            await api.clearHistory();
            update();
            return send("notice", { text: tr("已清空本地历史") });
          case "forget":
            await api.forget();
            return send("notice", { text: tr("已重置") });
          case "systemMotion":
            return api.systemMotion(msg.data);
          case "ready":
            return update("init");
          case "projectSymbols":
            return await api.projectSymbols();
          case "prefs":
            await api.prefs(msg.data);
            return send("notice", { text: tr("已保存") });
          case "cancel":
            pending = undefined;
            return fetching?.abort();
          case "switch":
            if (old) await api.select(old.id);
            return;
          case "delete":
            if (old) await api.remove(old);
            return;
          case "stopSpeed":
            speed?.abort();
            return;
          case "speed": {
            if (!old || (speed && !speed.signal.aborted)) return;
            const ctrl = (speed = new AbortController());
            const reply = (extra) =>
              speed === ctrl && send("speedResult", { id: old.id, ...extra });
            try {
              const result = await api.requests.run(old.id, ctrl, () =>
                require("./latency").benchmark(
                  old,
                  api.options(),
                  ctrl.signal,
                  (done) => reply({ done }),
                ),
              );
              reply({ result });
            } finally {
              if (ctrl.signal.aborted) reply({ cancelled: true });
              if (speed === ctrl) speed = undefined;
            }
            return;
          }
          case "test":
            send("tested", {
              testedId: old && (await api.test(old)) ? old.id : undefined,
            });
            return;
          case "models":
          case "save": {
            if (msg.id && !old) throw Error(tr("连接已变化，请刷新面板"));
            const request = pending;
            pending = undefined;
            const p = profileOf(msg.data, old);
            const destination = target(p);
            const approved =
              request &&
              request.token === msg.token &&
              request.action === msg.type &&
              request.destination === destination &&
              request.seq === msg.seq &&
              request.old === old;
            const confirm = () => {
              const token = crypto.randomUUID();
              pending = {
                token,
                action: msg.type,
                destination,
                seq: msg.seq,
                old,
              };
              return send("confirmAddress", {
                token,
                action: msg.type,
                url: p.url,
                modelsUrl: modelEndpoint(p),
              });
            };
            if (msg.type === "models") {
              const known =
                trusted.has(destination) ||
                profiles.some((saved) => target(saved) === destination);
              if (!known && msg.manual !== true) return send("modelsDone");
              fetching?.abort();
              const ctrl = (fetching = new AbortController());
              if (msg.manual === true) {
                if (
                  !known &&
                  (p.key ||
                    (old && new URL(old.url).origin !== new URL(p.url).origin))
                ) {
                  if (!approved) return confirm();
                  trusted.add(destination);
                }
                send("modelsTrusted");
              }
              const ids = await api.requests.run(old?.id, ctrl, () =>
                listModels(p, ctrl.signal, api.options().timeout),
              );
              if (!ctrl.signal.aborted) send("models", { ids });
              return;
            }
            if (!p.model) throw Error(tr("请填写模型 ID"));
            if ((!old || target(old) !== destination) && !approved)
              return confirm();
            if (await api.save(p, true)) update("init");
            return;
          }
        }
      } catch (e) {
        if (e.name === "AbortError") return;
        if (msg.type === "models" && !msg.manual) return send("modelsDone");
        send("error", { text: e.message, source: msg.type });
      }
    });
    const { renderHtml, webMessages } = require("./locale");
    page.webview.html = renderHtml(
      read("panel.html").replace(
        "{{VERSION}}",
        require("../package.json").version,
      ),
    )
      .replaceAll("NONCE", nonce)
      .replace("/*STYLE*/", () => read("panel.css"))
      .replace("/*SCRIPT*/", () =>
        [read("panelStats.js"), read("panel.js")]
          .join("\n")
          .replace("/*LOCALE*/{}", () =>
            JSON.stringify(webMessages()).replaceAll("<", "\\u003c"),
          ),
      );
  }
  return { open, update, dispose: () => page?.dispose() };
}
module.exports = { dashboard };
