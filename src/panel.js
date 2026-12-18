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

const DOCS_BASE =
  "https://github.com/xiezai-777/Tabloom/blob/main/docs/advanced.md";
const DOC_SECTIONS = {
  top: "",
  protocols: "#protocols--endpoints",
  styles: "#routing--completion-styles",
  adaptive: "#adaptive-strategies--guardrails",
  cache: "#caching--streaming",
  truncation: "#language-truncation--symbol-resolution",
  metrics: "#metrics--7-day-local-history",
};

const WEBVIEW_SCRIPTS = [
  "panelCore.js",
  "panelStats.js",
  "panelConnection.js",
  "panelSettings.js",
  "panel.js",
];

function dashboard(api) {
  let page, fetching, speed, discovery;
  function update(reason = "update") {
    if (!page) return;
    const { profiles = [], active = null } = api.state();
    const activeProfile = profiles.find((p) => p.id === active);
    page.webview.postMessage({
      type: reason,
      active,
      paused: Boolean(api.paused?.()),
      failure: api.failure?.() || "",
      host: api.host || "",
      effects: api.effects?.enabled,
      motion: api.effects?.motion,
      profiles: profiles.map((p) => ({
        ...publicInfo(p),
        stats: api.stats?.(p),
      })),
      prefs: api.options(),
      overrides: api.overrides?.(activeProfile) || [],
      project: api.projectStatus?.() || {
        trusted: false,
        globalEnabled: false,
        activeFolder: null,
        folders: [],
      },
      conflicts: api.conflicts?.info?.(),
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
      tr("Tabloom · 控制面板"),
      v.ViewColumn.Active,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [],
      },
    );
    const trusted = new Set();
    let pending, pendingResetToken;
    const target = (p) =>
      JSON.stringify([p.url, modelEndpoint(p), p.auth, p.protocol]);
    const panel = page,
      nonce = crypto.randomBytes(18).toString("hex");
    const read = (file) =>
      fs.readFileSync(path.join(__dirname, "..", "media", file), "utf8");
    page.onDidDispose(() => {
      page = undefined;
      speed?.abort();
      discovery?.abort();
      fetching?.abort();
    });
    page.webview.onDidReceiveMessage(async (msg) => {
      const { profiles = [] } = api.state();
      const old = profiles.find((p) => p.id === msg.id);
      const send = (type, extra = {}) =>
        panel.webview.postMessage({ type, seq: msg.seq, ...extra });
      try {
        switch (msg.type) {
          case "togglePause":
            await api.togglePause?.();
            update();
            return;
          case "setProjectAccess":
            await api.setProjectAccess?.(
              msg.data?.folderId,
              msg.data?.value,
            );
            update();
            return send("notice", { text: tr("已更新项目授权") });
          case "resetPreview": {
            const preview = api.resetPreview?.() || {
              items: [],
              preserved: [],
            };
            pendingResetToken = preview.items.length
              ? crypto.randomUUID()
              : undefined;
            return send("resetPreview", {
              preview,
              token: pendingResetToken,
            });
          }
          case "resetDefaults": {
            if (!pendingResetToken || msg.token !== pendingResetToken)
              throw Error(tr("请先预览将重置的设置项"));
            pendingResetToken = undefined;
            await api.resetDefaults?.();
            update("init");
            return send("notice", { text: tr("已恢复智能默认设置") });
          }
          case "openPrices":
            return api.openPrices?.();
          case "openSettings":
            await api.openSettings?.();
            return;
          case "inspectStyle":
            await api.inspectStyle?.();
            return;
          case "openDocs": {
            const hash =
              DOC_SECTIONS[msg.data] !== undefined
                ? DOC_SECTIONS[msg.data]
                : "";
            if (v.env?.openExternal && v.Uri?.parse)
              await v.env.openExternal(v.Uri.parse(DOCS_BASE + hash));
            return;
          }
          case "copilotLink":
            try {
              await api.conflicts?.setLinked?.(msg.data);
            } finally {
              update();
            }
            return;
          case "clearHistory":
            await api.clearHistory?.();
            update();
            return send("notice", { text: tr("已清空本地历史") });
          case "systemMotion":
            return api.systemMotion?.(msg.data);
          case "ready":
            return update("init");
          case "projectSymbols":
            await api.projectSymbols?.();
            update();
            return;
          case "prefs":
            await api.prefs(msg.data);
            update();
            return send("notice", { text: tr("已保存") });
          case "discover": {
            discovery?.abort();
            const ctrl = (discovery = new AbortController());
            const ports = await require("./local").discover(ctrl.signal);
            if (!ctrl.signal.aborted) send("discovered", { ports });
            return;
          }
          case "detectFim": {
            fetching?.abort();
            const ctrl = (fetching = new AbortController());
            const limit = setTimeout(() => ctrl.abort(), 15000);
            try {
              const format = await require("./local").detectFim(msg.data, ctrl);
              if (fetching === ctrl) send("fimDetected", { format });
            } finally {
              clearTimeout(limit);
            }
            return;
          }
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
                  { ...api.options(), meter: api.meter, callKind: "checks" },
                  ctrl.signal,
                  (done) => reply({ done }),
                ),
              );
              reply({ result });
            } finally {
              if (ctrl.signal.aborted) reply({ cancelled: true });
              if (speed === ctrl) speed = undefined;
              update();
            }
            return;
          }
          case "test": {
            const passed = Boolean(old && (await api.test(old)));
            send("tested", {
              testedId: passed ? old.id : undefined,
            });
            if (passed) send("connected", { id: old.id, model: old.model });
            return;
          }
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
            if (await api.save(p, true)) {
              update("init");
              send("connected", { id: p.id, model: p.model });
            }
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
        WEBVIEW_SCRIPTS.map((file) => read(file))
          .join("\n")
          .replace("/*LOCALE*/{}", () =>
            JSON.stringify(webMessages()).replaceAll("<", "\\u003c"),
          ),
      );
  }
  return { open, update, dispose: () => page?.dispose() };
}
module.exports = { dashboard, WEBVIEW_SCRIPTS };
