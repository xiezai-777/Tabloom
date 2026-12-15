// @ts-check
"use strict";
const { createHash } = require("node:crypto");
const { tr } = require("./locale");
const { isFim } = require("./modes");
const { scan, imports } = require("./declarations");
const { isLspLanguage, scanDocument } = require("./lspSymbols");
const { allowed } = require("./symbolPaths");
const until = "symbols.remindAfter",
  never = "symbols.dismissed";
const week = 7 * 24 * 60 * 60 * 1000;
const disclosure = () =>
  tr(
    "Tabloom 会读取本项目中相关的源文件，包括未打开的文件，并把筛选后的声明签名发送给当前模型。关闭后仍可使用当前文件补全。",
  );

/** @param {import("vscode").WorkspaceFolder} folder */
function key(folder) {
  return (
    "symbols.folder." +
    createHash("sha256").update(folder.uri.toString()).digest("hex")
  );
}
/** @param {import("vscode").TextDocument} doc */
function relevant(doc) {
  if (
    doc.lineCount > 16000 ||
    doc.offsetAt(doc.lineAt(doc.lineCount - 1).range.end) > 196608
  )
    return false;
  if (isLspLanguage(doc.languageId)) {
    return Boolean(scanDocument(doc.getText(), doc.languageId)?.relevant);
  }
  const java = doc.languageId === "java";
  const data = scan(doc.getText(), java);
  const info = data && imports(data.tokens, java);
  return !!info?.refs.some((r) =>
    java
      ? !r.implicit && !/^(?:java|javax|jdk|sun)(?:\.|$)/.test(r.pkg)
      : !!r.path,
  );
}
/**
 * The folder decision is private workspace state. A checked-in settings file
 * must never be able to opt the user in.
 * @param {typeof import("vscode")} v
 * @param {import("vscode").ExtensionContext} context
 * @param {{profile?:object,paused?:boolean}} conn
 * @param {()=>any} options
 * @param {(doc:any,opt:any)=>boolean} excluded
 * @param {()=>void} reset
 */
function symbolAccess(v, context, conn, options, excluded, reset) {
  const { window: w, workspace: ws } = v,
    { workspaceState: local, globalState: global } = context;
  let hits = 0,
    busy = false,
    disposed = false,
    epoch = 0,
    timer;
  const usable = (f) => f?.uri.scheme === "file" && !f.uri.authority;
  const folderOf = (doc) =>
    ws.isTrusted && doc?.uri?.scheme === "file" && !doc.uri.authority
      ? ws.getWorkspaceFolder?.(doc.uri)
      : undefined;
  const decision = (f) => (usable(f) ? local?.get(key(f)) : undefined);
  function effective(doc) {
    const opt = options();
    const value = decision(folderOf(doc));
    return typeof value === "boolean" ? { ...opt, symbolContext: value } : opt;
  }
  async function save(f, value) {
    if (
      disposed ||
      !ws.isTrusted ||
      !local ||
      !ws.workspaceFolders?.some((x) => key(x) === key(f))
    )
      return;
    await local.update(key(f), value);
    if (!disposed) reset();
  }
  async function setFolder(folderId, value) {
    if (disposed || !ws.isTrusted || !local) return false;
    const f = ws.workspaceFolders?.find((x) => usable(x) && key(x) === folderId);
    if (!f) return false;
    await save(f, value);
    return true;
  }
  function status() {
    const trusted = Boolean(ws.isTrusted);
    const globalEnabled = Boolean(options().symbolContext);
    const all = trusted ? ws.workspaceFolders?.filter(usable) || [] : [];
    const describe = (f) => {
      const dec = decision(f);
      const effective = typeof dec === "boolean" ? dec : globalEnabled;
      const source =
        dec === true
          ? "project"
          : dec === false
            ? "project-denied"
            : globalEnabled
              ? "global"
              : "off";
      return {
        id: key(f),
        name: f.name,
        fsPath: f.uri.fsPath,
        decision: dec,
        effective,
        source,
      };
    };
    const folders = all.map(describe);
    const activeDoc = w.activeTextEditor?.document;
    const active = folderOf(activeDoc);
    const activeFolder = active
      ? describe(active)
      : folders.length === 1
        ? folders[0]
        : null;
    return {
      trusted,
      globalEnabled,
      activeFolder,
      folders,
    };
  }
  async function manage() {
    const folders = ws.isTrusted ? ws.workspaceFolders?.filter(usable) : [];
    if (!folders?.length)
      return w.showInformationMessage(tr("请打开受信任的本地项目。"));
    const f =
      folders.length === 1
        ? folders[0]
        : (
            await w.showQuickPick(
              folders.map((folder) => ({
                folder,
                label: folder.name,
                description: folder.uri.fsPath,
              })),
              { title: tr("选择项目文件夹") },
            )
          )?.folder;
    if (!f) return;
    const choice = decision(f);
    const items = [
      { label: tr("仅对此项目开启"), value: true, detail: disclosure() },
      { label: tr("仅对此项目关闭"), value: false },
      {
        label: tr("跟随全局设置"),
        value: undefined,
        detail: options().symbolContext ? tr("全局已开启") : tr("全局已关闭"),
      },
    ].map((i) => ({
      ...i,
      description: i.value === choice ? tr("当前设置") : "",
    }));
    const picked = await w.showQuickPick(items, {
      title: tr("FIM 项目符号") + " · " + f.name,
      placeHolder: f.uri.fsPath,
    });
    if (picked) await save(f, picked.value);
  }
  function eligible(doc, profile) {
    if (
      disposed ||
      !local ||
      !profile ||
      conn.profile !== profile ||
      !isFim(profile) ||
      conn.paused ||
      w.activeTextEditor?.document !== doc ||
      doc.isClosed ||
      !/^(java|javascript|typescript|javascriptreact|typescriptreact|python|go|rust)$/.test(
        doc.languageId,
      ) ||
      global.get(never) ||
      global.get(until, 0) > Date.now()
    )
      return;
    const f = folderOf(doc);
    if (
      !usable(f) ||
      decision(f) !== undefined ||
      !allowed(f.uri.fsPath, doc.uri.fsPath)
    )
      return;
    const opt = options();
    if (!opt.symbolContext && !excluded(doc, opt)) return f;
  }
  async function suggest(doc, profile, version, generation) {
    if (busy || generation !== epoch || version !== doc.version) return;
    const f = eligible(doc, profile);
    if (!f || !relevant(doc)) return;
    busy = true;
    try {
      const project = tr("仅对此项目开启"),
        all = tr("全局开启"),
        stop = tr("不再提示");
      // Closing the toast also snoozes it. Record before awaiting a reply.
      await global.update(until, Date.now() + week);
      if (
        disposed ||
        generation !== epoch ||
        !ws.isTrusted ||
        w.activeTextEditor?.document !== doc ||
        conn.profile !== profile ||
        conn.paused
      )
        return;
      const answer = await w.showInformationMessage(
        tr("要让补全参考当前项目的 API 吗？") +
          " · " +
          f.name +
          "\n" +
          disclosure(),
        project,
        all,
        tr("稍后提醒"),
        stop,
      );
      if (disposed) return;
      if (answer === stop) return global.update(never, true);
      const current = folderOf(w.activeTextEditor?.document);
      if (
        generation !== epoch ||
        !current ||
        key(current) !== key(f) ||
        conn.profile !== profile ||
        conn.paused ||
        decision(f) !== undefined
      )
        return;
      if (answer === project) await save(f, true);
      else if (answer === all)
        await ws
          .getConfiguration("tabloom")
          .update("symbolContext", true, v.ConfigurationTarget.Global);
    } finally {
      busy = false;
    }
  }
  // Called only for successful, uncached FIM requests. Never delay delivery.
  function completed(doc) {
    const profile = conn.profile;
    if (busy || !eligible(doc, profile) || ++hits < 3) return;
    hits = 0;
    clearTimeout(timer);
    const version = doc.version,
      generation = epoch;
    timer = setTimeout(() => {
      void suggest(doc, profile, version, generation).catch(() => {});
    }, 150);
  }
  function invalidate() {
    epoch++;
    clearTimeout(timer);
  }
  return {
    effective,
    completed,
    manage,
    status,
    setFolder,
    invalidate,
    dispose() {
      disposed = true;
      invalidate();
    },
  };
}
module.exports = { symbolAccess };
