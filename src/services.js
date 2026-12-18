"use strict";
const { tr } = require("./locale");
const { readJSON } = require("./response");
const { endpoint, build, httpFailure, networkFailure } = require("./api");
const { measure } = require("./latency");
const { randomUUID } = require("node:crypto");
const {
  addressMode,
  modeOf,
  isFim,
  deepSeekOrigin,
  deepSeekFimUrl,
} = require("./modes");
const routes = {
  ollama: "/api/generate",
  responses: "/responses",
  messages: "/messages",
  chat: "/chat/completions",
};
function urls(input) {
  const { protocol, base, modelsPath } = input;
  const mode = addressMode(input);
  const fim = isFim(input);
  if (!Object.hasOwn(routes, protocol)) throw Error(tr("未知协议"));
  let u;
  try {
    u = new URL(base.trim());
  } catch {
    throw Error(tr("请填写完整地址"));
  }
  endpoint(u.href, protocol);
  if (u.search)
    throw Error(
      tr(
        "为避免泄露密钥，面板地址不接受查询参数。带参数的旧连接可用快速配置。",
      ),
    );
  let path = u.pathname.replace(/\/+$/, "");
  const native = fim && protocol === "chat" && input.fim === "infill";
  if (native && mode !== "exact") {
    u.pathname = path.replace(/\/(?:v1|infill)$/, "") + "/infill";
  } else if (protocol === "ollama" && mode !== "exact") {
    u.pathname =
      path.replace(/\/(?:api(?:\/generate)?|v1)$/, "") + "/api/generate";
  } else if (mode !== "exact") {
    path = path.replace(
      /\/(?:responses|chat\/completions|completions|messages)$/,
      "",
    );
    if (!fim) path = path.replace(/\/fim$/, "");
    const route =
      fim && input.fim !== "prefix" ? "/completions" : routes[protocol];
    if (
      route === "/completions" &&
      u.origin === deepSeekOrigin &&
      (!path || path === "/v1")
    )
      path = "/beta";
    u.pathname = (path || "/v1") + route;
  }
  const list = new URL(u);
  if (modelsPath) {
    if (!/^\/(?!\/)[a-zA-Z0-9_.~%/-]+$/.test(modelsPath))
      throw Error(tr("请填写以 / 开头的同站模型路径"));
    list.pathname = modelsPath;
  } else if (
    fim &&
    u.origin === deepSeekOrigin &&
    u.pathname.startsWith("/beta/")
  )
    list.pathname = "/models";
  else if (native)
    list.pathname = u.pathname.replace(/\/infill\/?$/, "") + "/v1/models";
  else if (protocol === "ollama")
    list.pathname = u.pathname.replace(/\/generate\/?$/, "") + "/tags";
  else
    list.pathname =
      u.pathname
        .replace(/\/+$/, "")
        .replace(
          /\/(?:responses|chat\/completions|(?:fim\/)?completions|messages)$/,
          "",
        ) + "/models";
  return { url: u.href, modelsUrl: list.href };
}
// Repair only previously generated URLs, without rewriting SecretStorage on activation.
function restoreProfile(p) {
  if (p.url?.startsWith(deepSeekOrigin + "/")) {
    const migrate = (id) => (id === "deepseek-chat" ? "deepseek-flash" : id);
    if (p.model === "deepseek-chat") p = { ...p, model: migrate(p.model) };
    if (p.fastModel === "deepseek-chat")
      p = { ...p, fastModel: migrate(p.fastModel) };
  }
  const url = deepSeekFimUrl(p);
  if (
    !url ||
    url === p.url ||
    !p.base ||
    new URL(p.base).origin !== deepSeekOrigin
  )
    return p;
  const modelsUrl =
    !p.modelsPath &&
    (!p.modelsUrl || p.modelsUrl === deepSeekOrigin + "/v1/models")
      ? deepSeekOrigin + "/models"
      : p.modelsUrl;
  return { ...p, url, modelsUrl };
}

function nextEditProfile(p) {
  if (!isFim(p) || p.protocol !== "chat") return p;
  const url = deepSeekFimUrl(p, { task: "next-edit" });
  const chat = { ...p, mode: "chat", fim: false };
  if (url) return { ...chat, url };
  if (addressMode(p) === "exact") {
    if (p.fim !== "prefix")
      throw Error(tr("下一处编辑需要 Chat 端点，请切换 Chat 模式"));
  } else {
    if (p.fim === "infill") chat.base = p.url.replace(/\/infill$/, "/v1");
    chat.url = urls(chat).url;
  }
  return chat;
}

function profileOf(data, prev) {
  if (data.protocol === "chat" && data.mode == null && data.fim == null)
    data = { ...data, mode: prev ? modeOf(prev) : "fim" };
  const { url, modelsUrl } = urls(data);
  const auth = data.auth;
  if (!["Bearer", "x-api-key", "无认证"].includes(auth))
    throw Error(tr("请检查认证方式"));
  const same =
    prev &&
    new URL(prev.url).origin === new URL(url).origin &&
    prev.auth === auth &&
    prev.protocol === data.protocol;
  const key =
    auth === "无认证" ? "" : data.key?.trim() || (same ? prev.key : "");
  if (!key && auth !== "无认证")
    throw Error(tr("请填写 API Key，跨源或变更协议、认证后需重新输入"));
  if (/[\r\n]/.test(key)) throw Error(tr("密钥包含换行"));
  const model = data.model?.trim() || "";
  const fastModel = data.fastModel?.trim() || "";
  if (fastModel.length > 512 || /[\r\n]/.test(fastModel))
    throw Error(tr("请检查快速模型 ID"));
  return {
    fast: !!data.fast,
    fastModel,
    id: prev?.id || randomUUID(),
    name: data.name?.trim() || new URL(url).host,
    model,
    protocol: data.protocol,
    base: data.base.trim(),
    mode: modeOf(data),
    addressMode: addressMode(data),
    modelsPath: data.modelsPath || "",
    url,
    modelsUrl,
    auth,
    key,
    fim: isFim(data) && (["prefix", "infill", "qwen"].includes(data.fim) ? data.fim : true),
    compat: !!data.compat,
  };
}
function publicInfo(p) {
  const { id, protocol, auth, name, model, fim, compat, modelsPath } = p;
  const base = new URL(p.base || p.url);
  base.search = "";
  base.hash = "";
  return {
    id,
    protocol,
    auth,
    name,
    model,
    fim,
    compat,
    mode: modeOf(p),
    addressMode: addressMode(p),
    modelsPath,
    base: base.href,
    fast: !!p.fast,
    fastModel: p.fastModel || "",
    hasKey: !!p.key,
    hasQuery: !!new URL(p.url).search,
  };
}
function modelEndpoint(p) {
  const u = new URL(p.url);
  if (
    isFim(p) &&
    u.origin === deepSeekOrigin &&
    u.pathname.startsWith("/beta/") &&
    !p.modelsPath &&
    (!p.modelsUrl || p.modelsUrl === u.origin + "/beta/models")
  )
    return u.origin + "/models";
  return (
    p.modelsUrl || urls({ ...p, addressMode: "exact", base: p.url }).modelsUrl
  );
}
async function listModels(p, signal, timeout = 30) {
  const url = new URL(modelEndpoint(p));
  if (url.origin !== new URL(p.url).origin)
    throw Error(tr("模型地址必须与补全地址同源"));
  const headers = build(p, {}, {}).headers;
  headers.accept = "application/json";
  delete headers["content-type"];
  const budget = { left: 1024 * 1024 };
  const ids = new Set(),
    timer = AbortSignal.timeout(timeout * 1000);
  const combined = signal ? AbortSignal.any([signal, timer]) : timer;
  try {
    for (let i = 0; i < 20; i++) {
      const r = await fetch(url, {
        headers,
        signal: combined,
        redirect: "error",
      });
      if (!r.ok) {
        await r.body?.cancel();
        throw Error(tr("模型列表 ") + httpFailure(r.status).message);
      }
      const json = await readJSON(r, budget),
        rows = Array.isArray(json)
          ? json
          : json?.data?.models || json?.data || json?.models;
      if (!Array.isArray(rows)) throw Error(tr("未识别模型列表格式"));
      for (const row of rows) {
        const id =
          typeof row === "string" ? row : row?.id || row?.name || row?.model;
        if (
          typeof id === "string" &&
          id.trim() &&
          id.length <= 512 &&
          !/[\r\n]/.test(id)
        )
          ids.add(id.trim());
      }
      if (
        !json.has_more ||
        !json.last_id ||
        url.searchParams.get("after_id") === json.last_id
      )
        break;
      url.searchParams.set("after_id", json.last_id);
    }
  } catch (e) {
    signal?.throwIfAborted();
    if (combined.aborted) throw Error(tr("列表请求已取消或超时"));
    if (e instanceof TypeError) throw networkFailure(e);
    if (e instanceof SyntaxError)
      throw Error(tr("无法连接或模型列表格式不兼容"));
    throw e;
  }
  if (!ids.size) throw Error(tr("未返回可用模型"));
  return [...ids].sort();
}
function stats(rows = []) {
  const ok = rows.filter((r) => r.ok),
    times = ok.map((r) => r.ms).sort((a, b) => a - b);
  const mean = (a) =>
    a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length) : null;
  return {
    count: rows.length,
    ok: ok.length,
    avg: mean(times),
    first: mean(ok.map((r) => r.first)),
    p95: times[Math.ceil(times.length * 0.95) - 1] ?? null,
    last: rows.at(-1)?.ms ?? null,
  };
}
function measurements() {
  const store = new Map();
  const blank = () => ({ count: 0, ok: 0, first: 0, total: 0 });
  const totals = { fim: blank(), chat: blank() };
  const key = (p) =>
    JSON.stringify([
      p.id,
      p.protocol,
      p.url,
      p.model,
      p.fast,
      p.fastModel,
      modeOf(p),
      p.fim,
    ]);
  return {
    get: (p) => ({
      ...stats(store.get(key(p))),
      recent: (store.get(key(p)) || []).at(-1),
      failure: (store.get(key(p)) || []).findLast((r) => r.error),
      series: (store.get(key(p)) || []).filter((r) => r.ok).map((r) => r.ms),
    }),
    compare: () =>
      Object.entries(totals).map(([mode, s]) => {
        const mean = (sum) => (s.ok ? Math.round(sum / s.ok) : "—");
        return (
          (mode === "fim" ? "FIM" : "Chat") +
          " · " +
          s.count +
          tr(" 次 · 首字 ") +
          mean(s.first) +
          tr(" ms · 平均耗时 ") +
          mean(s.total) +
          " ms"
        );
      }),
    clear: () => {
      store.clear();
      totals.fim = blank();
      totals.chat = blank();
    },
    async run(p, opt, ctx, ctrl) {
      return measure(p, opt, ctx, ctrl, (row) => {
        if (ctx.task === "next-edit") return;
        const summary = totals[modeOf(p)];
        summary.count++;
        if (row.ok) {
          summary.ok++;
          summary.first += row.first;
          summary.total += row.ms;
        }
        const k = key(p);
        store.set(k, [...(store.get(k) || []).slice(-49), row]);
      });
    },
  };
}
function parseEdit(raw, ctx) {
  let edit;
  try {
    edit = JSON.parse(
      raw
        .trim()
        .replace(/^\x60{3}(?:json)?\s*/i, "")
        .replace(/\s*\x60{3}$/, ""),
    );
  } catch {
    throw Error(tr("模型没有返回有效编辑 JSON"));
  }
  if (!edit || (typeof edit === "object" && !Object.keys(edit).length)) return;
  function invalid() {
    throw Object.assign(Error(tr("建议与原文不匹配，已忽略")), {
      code: "STALE_EDIT",
    });
  }
  if (
    !Number.isInteger(edit.line) ||
    typeof edit.before !== "string" ||
    typeof edit.after !== "string"
  )
    invalid();
  const normalize = (s) => s.replace(/\r\n/g, "\n");
  const anchor = normalize(edit.before),
    replacement = normalize(edit.after);
  if (
    [anchor, replacement].some(
      (s) =>
        s.length > 4000 ||
        /[\r\0]/.test(s) ||
        s.split("\n").length > 12 ||
        s.split("\n").some((line) => line.length > 2000),
    )
  )
    invalid();
  const lines = anchor.split("\n");
  const rows = lines.map((_, i) =>
    ctx.lines.find((r) => r.line === edit.line + i),
  );
  if (rows.some((r) => !r)) invalid();
  const before = rows.map((r) => r.text).join("\n");
  const start = before.indexOf(anchor);
  if (
    before !== anchor &&
    (lines.length > 1 ||
      replacement.includes("\n") ||
      !anchor.trim() ||
      start < 0 ||
      before.lastIndexOf(anchor) !== start)
  )
    invalid();
  const after =
    before.slice(0, start) + replacement + before.slice(start + anchor.length);
  if (before === after) return;
  if (before !== anchor) {
    const left = before.slice(0, start).trim();
    const right = before.slice(start + anchor.length).trim();
    if (
      (left && replacement.trimStart().startsWith(left)) ||
      (right && replacement.trimEnd().endsWith(right))
    )
      invalid();
  }
  if (!require("./quality").safeEdit(before, after, ctx.language)) invalid();
  return { line: edit.line, before, after };
}
module.exports = {
  restoreProfile,
  nextEditProfile,
  modelEndpoint,
  urls,
  profileOf,
  publicInfo,
  listModels,
  measurements,
  stats,
  parseEdit,
};
