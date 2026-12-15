"use strict";

// Only query the local desktop. A remote host's accessibility preferences
// describe the server, not the VS Code window.
function desktopMotion(v, context, apply) {
  if (
    !v.env ||
    v.env.uiKind !== v.UIKind?.Desktop ||
    (v.env.remoteName &&
      context.extension?.extensionKind !== v.ExtensionKind?.UI)
  )
    return;
  const command = {
    win32: [
      process.env.SystemRoot + "\\System32\\reg.exe",
      [
        "query",
        "HKCU\\Control Panel\\Desktop\\WindowMetrics",
        "/v",
        "MinAnimate",
      ],
      /REG_SZ\s+0\s*$/i,
    ],
    darwin: [
      "/usr/bin/defaults",
      ["read", "com.apple.universalaccess", "reduceMotion"],
      /^1\s*$/,
    ],
    linux: [
      "/usr/bin/gsettings",
      ["get", "org.gnome.desktop.interface", "enable-animations"],
      /^false\s*$/,
    ],
  }[process.platform];
  if (!command) return;
  const [file, args, reduced] = command;
  let child,
    disposed = false;
  function read() {
    if (
      child ||
      v.workspace.getConfiguration("workbench").get("reduceMotion") !== "auto"
    )
      return;
    child = require("node:child_process").execFile(
      file,
      args,
      { timeout: 1200, windowsHide: true },
      (error, value) => {
        child = undefined;
        if (!disposed && (!error || process.platform === "darwin"))
          apply(!error && reduced.test(value));
      },
    );
  }
  context.subscriptions.push(
    v.window.onDidChangeWindowState((e) => {
      if (e.focused) read();
    }),
    v.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("workbench.reduceMotion")) read();
    }),
    {
      dispose: () => {
        disposed = true;
        child?.kill();
      },
    },
  );
  read();
}
module.exports = { desktopMotion };
