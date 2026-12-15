"use strict";
const { tr } = require("./locale");
const { endpoint } = require("./api");
const storage = "tabloom.connection.v1";
const { restoreProfile } = require("./services");
/** @typedef {{id:string, model:string, url:string, protocol:string, key?:string}} Connection */
function connections(
  v,
  { secrets, globalState, subscriptions },
  requests,
  { reset, refresh, removed, names },
) {
  const { window: w, commands } = v;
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
    result.profiles = result.profiles.map(restoreProfile);
    return result;
  }
  async function readConnections() {
    let raw;
    try {
      raw = await secrets.get(storage);
      if (raw != null) hadStored = true;
    } catch {
      void w.showErrorMessage(tr("无法读取连接数据，请检查密钥存储"));
      return empty();
    }
    try {
      return decode(raw);
    } catch {
      void w
        .showWarningMessage(tr("连接数据损坏，已重置"), tr("清除"))
        .then(async (choice) => {
          if (choice === tr("清除") && (await secrets.get(storage)) === raw)
            await secrets.delete(storage);
        })
        .catch(() => w.showErrorMessage(tr("无法清除损坏的连接数据")));
      return empty();
    }
  }
  let state = empty(),
    profile,
    hadStored = false;
  let paused = globalState.get("paused", false);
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
    return refresh();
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
        tr("保存并启用 ") + p.model + tr("？"),
        {
          modal: true,
          detail:
            tr("补全将向 ") +
            p.url +
            tr(" 发送光标附近代码，可能产生费用。") +
            (p.modelsUrl
              ? tr("\n模型列表请求将发往 ") + p.modelsUrl + tr("。")
              : "") +
            tr("\n请确认地址可信。"),
        },
        tr("保存并启用"),
      ))
    )
      return false;
    const list = state.profiles.filter((x) => x.id !== p.id);
    await persist([...list, p], p.id);
    paused = false;
    await globalState.update("paused", false);
    await refresh();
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
        tr("删除连接 ") + p.name + tr(" 和对应密钥？"),
        { modal: true },
        tr("删除"),
      ))
    )
      return;

    await persist(
      state.profiles.filter((x) => x.id !== p.id),
      p.id === state.active ? null : state.active,
    );
    removed(p.id);
  }

  let generation = 0;
  async function reload() {
    const ticket = ++generation;
    const next = await readConnections();
    if (ticket === generation) await load(next);
  }
  subscriptions.push(secrets.onDidChange((e) => e.key === storage && reload()));
  async function toggle() {
    paused = !paused;
    reset();
    await globalState.update("paused", paused);
    await refresh();
    await commands.executeCommand("editor.action.inlineSuggest.hide");
  }
  return {
    get state() {
      return state;
    },
    get profile() {
      return profile;
    },
    get paused() {
      return paused;
    },
    get hadStored() {
      return hadStored;
    },
    save,
    select,
    remove,
    reload,
    toggle,
    clear: async () => {
      await persist([], null);
      removed();
    },
  };
}
module.exports = { connections };
