"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { symbolAccess } = require("../src/symbolAccess");
const { setLanguage } = require("../src/locale");
const { join, resolve } = require("node:path");
const { setImmediate: flush } = require("node:timers/promises");
const source = "import {sum} from './calc'; sum(";
function fixture(t) {
  setLanguage("zh-cn");
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 10000 });
  const state = () => {
    const data = new Map();
    return {
      data,
      get: (k, d) => data.get(k) ?? d,
      update: async (k, x) =>
        x === undefined ? data.delete(k) : data.set(k, x),
    };
  };
  const globalState = state(),
    workspaceState = state(),
    ctx = { globalState, workspaceState };
  const uri = (fsPath) => ({ fsPath, scheme: "file", toString: () => fsPath });
  const folders = ["first", "second"].map((name) => ({
    name,
    uri: uri(resolve(name)),
  }));
  let reads = 0,
    resets = 0,
    choice,
    manual = 0,
    global = false;
  const docs = folders.map((f) => ({
    uri: uri(join(f.uri.fsPath, "index.ts")),
    languageId: "typescript",
    version: 1,
    lineCount: 1,
    lineAt: () => ({ range: { end: source.length } }),
    offsetAt: (n) => n,
    getText: () => {
      reads++;
      return source;
    },
  }));
  const prompts = [],
    updates = [];
  const conn = { profile: { protocol: "chat", mode: "fim" }, paused: false };
  const w = {
    activeTextEditor: { document: docs[0] },
    showInformationMessage: async (...args) => {
      prompts.push(args);
      return choice;
    },
    showQuickPick: async (items) =>
      items[0].folder ? items[0] : items[manual],
  };
  const ws = {
    isTrusted: true,
    workspaceFolders: folders,
    getWorkspaceFolder: (u) =>
      folders.find((f) => u.fsPath.startsWith(f.uri.fsPath)),
    getConfiguration: () => ({
      update: async (...args) => {
        updates.push(args);
        global = args[1];
      },
    }),
  };
  const v = { workspace: ws, window: w, ConfigurationTarget: { Global: 1 } };
  const create = () =>
    symbolAccess(
      v,
      ctx,
      conn,
      () => ({ symbolContext: global }),
      (d) => !!d.excluded,
      () => resets++,
    );
  const api = create();
  t.after(() => api.dispose());
  async function trigger(answer, n = 3) {
    choice = answer;
    for (let i = 0; i < n; i++) api.completed(w.activeTextEditor.document);
    t.mock.timers.tick(200);
    await flush();
  }
  return {
    globalState,
    workspaceState,
    updates,
    docs,
    conn,
    w,
    ws,
    api,
    create,
    prompts,
    trigger,
    get reads() {
      return reads;
    },
    get resets() {
      return resets;
    },
    pick(i) {
      manual = i;
    },
  };
}
test("third successful completion offers local opt-in; isolation, persistence and revocation", async (t) => {
  const f = fixture(t);
  const [a, b] = f.docs;
  await f.trigger(undefined, 2);
  assert.equal(f.reads, 0);
  await f.trigger("仅对此项目开启", 1);
  assert.equal(f.reads, 1);
  assert.equal(f.prompts.length, 1);
  assert.match(f.prompts[0][0], /要让补全参考当前项目的 API 吗？/);
  assert.match(f.prompts[0][0], /未打开的文件.*声明签名/);
  assert.equal(f.api.effective(a).symbolContext, true);
  assert.equal(f.api.effective(b).symbolContext, false);
  assert.equal(f.api.effective().symbolContext, false);
  assert.deepEqual(f.updates, []);
  assert.equal(f.resets, 1);
  assert.doesNotMatch(
    JSON.stringify([...f.workspaceState.data]),
    /first|index.ts|sum/,
  );
  const again = f.create();
  assert.equal(again.effective(a).symbolContext, true);
  f.pick(1);
  await again.manage();
  assert.equal(again.effective(a).symbolContext, false);
  f.pick(2);
  await again.manage();
  assert.equal(f.workspaceState.data.size, 0);
  again.dispose();
});
test("global enable is explicit and a folder can opt out", async (t) => {
  const f = fixture(t);
  await f.trigger("全局开启");
  assert.deepEqual(f.updates, [["symbolContext", true, 1]]);
  f.pick(1);
  await f.api.manage();
  assert.equal(f.api.effective(f.docs[0]).symbolContext, false);
  assert.equal(f.api.effective(f.docs[1]).symbolContext, true);
});
test("seven-day snooze across projects, permanent dismissal and manual opt-in", async (t) => {
  const f = fixture(t);
  await f.trigger("稍后提醒");
  f.w.activeTextEditor.document = f.docs[1];
  t.mock.timers.tick(7 * 86400000 - 500);
  await f.trigger();
  assert.equal(f.prompts.length, 1);
  t.mock.timers.tick(1000);
  await f.trigger("不再提示");
  t.mock.timers.tick(365 * 86400000);
  await f.trigger();
  assert.equal(f.prompts.length, 2);
  await f.api.manage();
  assert.equal(f.api.effective(f.docs[0]).symbolContext, true);
});
test("stale or concurrent notifications cannot enable the wrong project", async (t) => {
  const f = fixture(t),
    choice = Promise.withResolvers();
  await f.trigger(choice.promise);
  f.w.activeTextEditor.document = f.docs[1];
  await f.trigger("全局开启");
  choice.resolve("仅对此项目开启");
  await flush();
  assert.equal(f.prompts.length, 1);
  assert.equal(f.workspaceState.data.size, 0);
  assert.equal(f.updates.length, 0);
});
test("unsupported, excluded, paused, untrusted, remote and chat contexts never read text", async (t) => {
  const f = fixture(t),
    d = f.docs[0];
  for (const [obj, name, value] of [
    [f.ws, "isTrusted", false],
    [f.conn, "paused", true],
    [f.conn.profile, "mode", "chat"],
    [d, "excluded", true],
    [d.uri, "scheme", "vscode-remote"],
    [d, "languageId", "python"],
  ]) {
    const old = obj[name];
    obj[name] = value;
    await f.trigger();
    obj[name] = old;
  }
  assert.equal(f.reads, 0);
  for (const code of [
    "const value=1;",
    "import {x} from 'dep'; x()",
    "import {x} from './lib'; y()",
    "// import {sum} from './calc'; sum()",
  ]) {
    d.getText = () => code;
    await f.trigger();
  }
  d.languageId = "java";
  d.getText = () => "import java.util.List; class A { List items; }";
  await f.trigger();
  assert.equal(f.prompts.length, 0);
  d.getText = () => "import demo.util.Transfer; class A { void x(){ Transfer.";
  await f.trigger();
  assert.equal(f.prompts.length, 1);
});
test("checked-in settings cannot grant symbol access", () => {
  const { settings } = require("../src/settings");
  let globalValue;
  const ws = {
    getConfiguration: () => ({
      get: (k) => k === "symbolContext",
      inspect: () => ({
        workspaceValue: true,
        workspaceFolderValue: true,
        globalValue,
      }),
    }),
  };
  assert.equal(settings({}, ws).options().symbolContext, false);
  globalValue = true;
  assert.equal(settings({}, ws).options().symbolContext, true);
});
test("multi-root status tracks active folder and direct setFolder revokes cleanly", async (t) => {
  const f = fixture(t);
  const [a, b] = f.docs;
  const s0 = f.api.status();
  assert.equal(s0.trusted, true);
  assert.equal(s0.folders.length, 2);
  assert.equal(s0.activeFolder.name, "first");
  assert.equal(s0.activeFolder.effective, false);
  assert.equal(s0.activeFolder.source, "off");

  await f.api.setFolder(s0.activeFolder.id, true);
  assert.equal(f.api.effective(a).symbolContext, true);
  assert.equal(f.api.effective(b).symbolContext, false);
  assert.equal(f.api.status().activeFolder.source, "project");

  // Switching active editor to folder B syncs status to unauthorized folder B.
  f.w.activeTextEditor.document = b;
  const sB = f.api.status();
  assert.equal(sB.activeFolder.name, "second");
  assert.equal(sB.activeFolder.effective, false);
  assert.equal(sB.activeFolder.source, "off");

  // Revoking folder A immediately resets and blocks folder A access.
  await f.api.setFolder(s0.activeFolder.id, false);
  assert.equal(f.api.effective(a).symbolContext, false);
  assert.equal(f.api.effective(b).symbolContext, false);
});
