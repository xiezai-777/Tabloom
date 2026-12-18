"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { runInNewContext } = require("node:vm");
const { profileOf, publicInfo } = require("../src/services");

// Execute the webview's real event handlers without a VS Code dependency.
function panel() {
  const messages = [],
    fields = new Map();
  function field(id) {
    if (!fields.has(id)) {
      const attrs = new Map();
      const children = [];
      const classes = new Set();
      fields.set(id, {
        id,
        value: "",
        checked: false,
        hidden: false,
        textContent: "",
        type:
          id === "maxLines" ||
          id === "maxTokens" ||
          id === "delay" ||
          id === "timeout"
            ? "number"
            : [
                  "fast",
                  "exact",
                  "compat",
                  "autoNext",
                  "usageHistory",
                  "finishBlock",
                  "crossFile",
                  "symbolContext",
                  "diagnostics",
                  "style",
                  "completeComments",
                  "commentCode",
                  "auto",
                  "stream",
                  "visualEffects",
                  "copilotLink",
                ].includes(id)
              ? "checkbox"
              : "text",
        focus() {},
        reset() {},
        validity: { valid: true },
        dataset: {},
        querySelector: () => null,
        querySelectorAll: () => [],
        classList: {
          toggle(name, flag) {
            if (flag === undefined) {
              if (classes.has(name)) classes.delete(name);
              else classes.add(name);
            } else if (flag) classes.add(name);
            else classes.delete(name);
          },
          add(name) {
            classes.add(name);
          },
          contains(name) {
            return classes.has(name);
          },
        },
        replaceChildren(...nodes) {
          children.length = 0;
          children.push(...nodes);
        },
        append(...nodes) {
          children.push(...nodes);
        },
        get children() {
          return children;
        },
        setAttribute(k, v) {
          attrs.set(k, v);
        },
        getAttribute(k) {
          return attrs.get(k);
        },
      });
    }
    return fields.get(id);
  }
  const presetButtons = [
    {
      dataset: {
        protocol: "chat",
        mode: "fim",
        base: "https://api.deepseek.com/beta",
        model: "deepseek-flash",
        list: "/models",
      },
    },
    {
      dataset: {
        protocol: "ollama",
      },
    },
  ];
  field("starters").querySelectorAll = () => presetButtons;
  const context = {
    URL,
    Event: class {},
    Option: class {
      constructor(t, v) {
        this.text = t;
        this.value = v;
      }
    },
    acquireVsCodeApi: () => ({ postMessage: (m) => messages.push(m) }),
    document: {
      body: { classList: { toggle() {} } },
      getElementById: field,
      querySelectorAll: () => [],
      createElement: (tag) => {
        const node = {
          tag,
          textContent: "",
          className: "",
          children: [],
          append(...items) {
            this.children.push(...items);
          },
          setAttribute() {},
        };
        return node;
      },
    },
    window: {
      addEventListener(type, fn) {
        if (type === "message") this.message = fn;
      },
    },
    navigator: { platform: "" },
    MutationObserver: class {
      observe() {}
    },
    clearTimeout,
    setTimeout,
  };
  runInNewContext(
    [
      "panelCore.js",
      "panelStats.js",
      "panelConnection.js",
      "panelSettings.js",
      "panel.js",
    ]
      .map((file) => readFileSync(require.resolve("../media/" + file), "utf8"))
      .join("\n"),
    context,
  );
  field("base").value = "https://example.com/v1";
  field("model").value = "demo";
  field("auth").value = "Bearer";
  field("protocol").value = "chat";
  return { field, messages, context, presetButtons };
}

for (const action of ["models", "save"]) {
  test("new connection forwards API key for " + action, () => {
    const { field, messages } = panel();
    field("key").value = " test-secret ";
    if (action === "models") field("fetch").onclick();
    else field("connection").onsubmit({ preventDefault() {} });
    const message = messages.at(-1);
    assert.equal(message.type, action);
    const profile = profileOf(message.data);
    assert.equal(profile.key, "test-secret");
    assert.equal(publicInfo(profile).hasKey, true);
    assert(!JSON.stringify(publicInfo(profile)).includes("test-secret"));
    const blank = { ...message.data, key: "" };
    assert.equal(profileOf(blank, profile).key, profile.key);
    assert.throws(
      () => profileOf({ ...blank, base: "https://other.example" }, profile),
      /API Key/,
    );
  });
}

test("unconfirmed key changes cannot trigger an automatic model request", async () => {
  const { field, messages } = panel();
  field("key").value = "dummy";
  field("key").onpaste();
  field("key").onchange();
  await new Promise((r) => setTimeout(r, 550));
  assert(!messages.some((m) => m.type === "models"));
  assert.match(field("hint").textContent, /先保存确认/);
  field("fetch").onclick();
  assert.equal(messages.at(-1).manual, true);
  field("modelsPath").value = "/unapproved";
  field("modelsPath").onchange();
  assert.match(field("hint").textContent, /先保存确认/);
});

test("same origin edits are neutral, cross origin changes warn", () => {
  const { field, context } = panel();
  runInNewContext(
    'id="p";profiles=[{id,base:"https://example.com/v1",hasKey:true,protocol:"chat",auth:"Bearer"}];trustedTarget=target()',
    context,
  );
  let error;
  field("hint").classList.toggle = (_, v) => (error = v);
  field("base").value = "https://example.com/beta";
  field("base").onchange();
  assert.equal(field("hint").textContent, "地址已修改，保存后生效");
  assert.equal(error, false);
  field("base").value = "https://other.example.com";
  field("key").value = "dummy";
  field("base").onchange();
  assert.equal(error, true);
});

test("inline confirmation is text-only, cancellable and bound to the current form", () => {
  const { context, field, messages } = panel();
  const save = () => field("connection").onsubmit({ preventDefault() {} });
  save();
  const ask = () =>
    context.window.message({
      data: {
        seq: messages.at(-1).seq,
        type: "confirmAddress",
        token: "one",
        action: "save",
        url: "https://example.org",
        modelsUrl: "https://example.org/models",
      },
    });
  ask();
  assert.equal(field("addressCheck").hidden, false);
  assert.match(field("addressDetail").textContent, /可能产生费用/);
  field("cancelAddress").onclick();
  field("approveAddress").onclick();
  assert.equal(messages.at(-1).type, "cancel");
  save();
  ask();
  field("approveAddress").onclick();
  assert.equal(messages.at(-1).token, "one");
  assert.equal(field("addressCheck").hidden, true);
});

test("presets protect custom drafts; local Ollama discovers loopback only and remote presets never auto-send", () => {
  const { field, messages, context, presetButtons } = panel();
  field("key").value = "private";
  runInNewContext("dirty = true", context);
  presetButtons[0].onclick();
  assert.equal(field("base").value, "https://example.com/v1");
  assert.equal(field("key").value, "private");
  assert(!messages.some((m) => m.type === "models"));

  // Fresh form: DeepSeek preset fills endpoint & model without sending network request.
  const fresh = panel();
  fresh.field("base").value = "";
  fresh.field("model").value = "";
  fresh.presetButtons[0].onclick();
  assert.equal(fresh.field("base").value, "https://api.deepseek.com/beta");
  assert.equal(fresh.field("model").value, "deepseek-flash");
  assert.equal(fresh.field("mode").value, "fim");
  assert.equal(
    fresh.messages.filter((m) => m.type === "models").length,
    0,
  );

  // Fresh form: Local Ollama preset discovers loopback models only.
  const local = panel();
  local.field("base").value = "";
  local.field("model").value = "";
  local.presetButtons[1].onclick();
  const reqs = local.messages.filter((m) => m.type === "models");
  assert.equal(reqs.length, 1);
  assert.equal(reqs[0].data.base, "http://127.0.0.1:11434");
  assert.equal(reqs[0].data.protocol, "ollama");
  assert.equal(reqs[0].data.key, "");
});

test("workspace authorization is managed outside the global preferences form", () => {
  const { field, messages } = panel();
  field("projectSymbols").onclick();
  assert.equal(messages.at(-1).type, "projectSymbols");
  assert.equal(messages.at(-1).data, undefined);
});

test("1.7.0 style switch, custom banner, reset preview, ready banner, empty metrics and multi-root sync", () => {
  const { field, messages, context } = panel();
  context.window.message({
    data: {
      type: "init",
      active: "p1",
      paused: false,
      failure: "",
      profiles: [
        {
          id: "p1",
          name: "DeepSeek",
          model: "deepseek-flash",
          protocol: "chat",
          mode: "fim",
          auth: "Bearer",
          base: "https://api.deepseek.com/beta",
          hasKey: true,
          stats: {
            ok: 0,
            count: 0,
            avg: null,
            first: null,
            p95: null,
            series: [],
            usage: { calls: 0, ready: 1, accepted: 1, chars: 12, p50: null, p95: null },
            today: { calls: 0, ready: 1, accepted: 1, chars: 12 },
          },
        },
      ],
      prefs: {
        completionStyle: "smart",
        autoNext: true,
        maxLines: 2,
        maxTokens: 96,
        delay: 150,
        timeout: 30,
        excludedLanguages: ["plaintext", "log"],
      },
      overrides: [{ key: "maxLines", value: 2, preset: 4, scope: "user", constrains: true }],
      project: {
        trusted: true,
        globalEnabled: false,
        activeFolder: {
          id: "f1",
          name: "proj-a",
          decision: true,
          effective: true,
          source: "project",
        },
        folders: [
          { id: "f1", name: "proj-a", decision: true, effective: true, source: "project" },
          { id: "f2", name: "proj-b", decision: undefined, effective: false, source: "off" },
        ],
      },
    },
  });

  // Insufficient samples show 暂无数据 for latency & acceptance rate.
  assert.equal(field("statusLatency").textContent, "暂无数据");
  assert.equal(field("todayRate").textContent, "暂无数据");
  assert.equal(field("todayAccepted").textContent, "1");
  assert.equal(field("customBanner").hidden, false);
  assert.match(field("customSummary").textContent, /部分参数已自定义/);
  assert.equal(field("projectFolderName").textContent, "proj-a");
  assert.match(field("projectAuthSource").textContent, /仅此项目授权/);

  // Switching style sends ONLY completionStyle, never rewrites maxLines.
  field("styleFull").onclick();
  assert.deepEqual({ ...messages.at(-1).data }, { completionStyle: "full" });

  // Advanced save only sends modified fields.
  field("crossFile").checked = true;
  field("crossFile").onchange();
  field("advancedForm").onsubmit({ preventDefault() {} });
  assert.deepEqual({ ...messages.at(-1).data }, { crossFile: true });

  // Reset preview -> confirm sends token.
  field("resetDefaultsBtn").onclick();
  assert.equal(messages.at(-1).type, "resetPreview");
  context.window.message({
    data: {
      type: "resetPreview",
      token: "reset-tok-1",
      preview: {
        items: [{ key: "maxLines", value: 2, scope: "user" }],
        preserved: ["connections", "excludedLanguages", "projectAuth", "privacy"],
      },
    },
  });
  assert.equal(field("resetPreviewBox").hidden, false);
  assert.equal(field("resetPreviewList").children.length, 1);
  field("confirmReset").onclick();
  assert.equal(messages.at(-1).type, "resetDefaults");
  assert.equal(messages.at(-1).token, "reset-tok-1");

  // Multi-root update switches displayed folder to unauthorized proj-b.
  context.window.message({
    data: {
      type: "update",
      active: "p1",
      profiles: [],
      project: {
        trusted: true,
        globalEnabled: false,
        activeFolder: {
          id: "f2",
          name: "proj-b",
          decision: undefined,
          effective: false,
          source: "off",
        },
        folders: [
          { id: "f1", name: "proj-a", decision: true, effective: true, source: "project" },
          { id: "f2", name: "proj-b", decision: undefined, effective: false, source: "off" },
        ],
      },
    },
  });
  assert.equal(field("projectFolderName").textContent, "proj-b");
  assert.equal(field("projectEnable").hidden, false);
  assert.equal(field("projectRevoke").hidden, true);

  // Connected event shows first-run ready guidance.
  context.window.message({ data: { type: "connected", id: "p1", model: "deepseek-flash" } });
  assert.equal(field("readyBanner").hidden, false);
});

test("economy stops auto requests without changing manual completion, meter labels partial costs", () => {
  const {field, messages, context} = panel();
  context.window.message({data: {
    type:"init", active:"p", prefs:{autoNext:true, nextPolicy:"balanced"},
    profiles:[{id:"p",name:"Demo",protocol:"chat",model:"demo",mode:"fim",base:"https://example.com",stats:{
      meter:{inline:3, next:2, checks:1, cache:4, reported:3, estimated:1, incomplete:2,
        unpriced:1, input:80, cached:3, output:19, cost:0.007}
    }}]
  }});
  assert.equal(field("meterCount").textContent,"6");
  assert.equal(field("meterHits").textContent,"4 · 57%");
  assert.match(field("meterCost").textContent,/部分 .*0.0070/);
  assert.equal(field("balanced").getAttribute("aria-pressed"),"true");
  const stats = {meter:{inline:12,next:0,checks:0,cache:0,reported:10,estimated:2,
    unpriced:2,incomplete:0,cost:0.015,input:123,output:45,cached:1,empty:1}};
  context.window.message({data:{type:"update",active:"p",profiles:[{
    id:"p",name:"Demo",protocol:"chat",model:"demo",mode:"fim",stats
  }]}});
  assert.match(field("meterTokens").textContent,/每千次已定价请求约 ¥1.500/);
  field("economy").onclick();
  assert.deepEqual({...messages.at(-1).data},{autoNext:false});
  field("continuous").onclick();
  assert.deepEqual({...messages.at(-1).data},{autoNext:true,nextPolicy:"continuous"});
  field("balanced").onclick();
  assert.deepEqual({...messages.at(-1).data},{autoNext:true,nextPolicy:"balanced"});
});

test("local presets auto-select verified FIM, preserve the list and ignore stale results", () => {
  for (const port of ["1234", "8080", "8000"]) {
    const { field, context, messages } = panel();
    field("base").value = field("model").value = "";
    runInNewContext('applyPreset({protocol:"chat",local:"' + port + '"})', context);
    const req = messages.at(-1);
    assert.equal(req.type, "models");
    assert.equal(req.data.base, "http://127.0.0.1:" + port + "/v1");
    assert.equal(req.data.auth, "无认证");
    assert.equal(req.data.compat, true);
    assert.equal(req.data.mode, "chat");
    const reply = (data) => context.window.message({ data });
    reply({ type: "models", seq: req.seq, ids: ["Qwen2.5-Coder"] });
    const probe = messages.at(-1);
    assert.equal(probe.type, "detectFim");
    assert.equal(field("saveConnection").disabled, true);
    const format = port === "8080" ? "infill" : "qwen";
    reply({ type: "fimDetected", seq: probe.seq, format });
    assert.equal(field("mode").value, "fim");
    assert.equal(field("fim").value, format);
    assert.equal(field("saveConnection").disabled, false);
    assert.equal(field("modelChoices").children.length, 1);
    field("model").value = "other";
    field("model").onchange();
    const newer = messages.at(-1);
    reply({ type: "fimDetected", seq: probe.seq, format });
    assert.equal(field("mode").value, "chat");
    reply({ type: "fimDetected", seq: newer.seq, format: false });
    assert.equal(field("mode").value, "chat");
    field("mode").onchange();
    const count = messages.length;
    field("model").onchange();
    assert.equal(messages.length, count);
  }
});
