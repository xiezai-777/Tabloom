"use strict";
const { tr } = require("./locale");

const { isDeepStrictEqual: equal } = require("node:util");
const key = "copilotControl.v1";
const providers = [
  ["Continue", "continue.continue"],
  ["Tabnine", "tabnine.tabnine-vscode"],
  ["Windsurf", "codeium.codeium", "codeium.windsurf-plugin"],
  ["Amazon Q", "amazonwebservices.amazon-q-vscode"],
  ["Kilo Code", "kilocode.kilo-code"],
  ["Supermaven", "supermaven.supermaven"],
  ["CodeGeeX", "aminer.codegeex"],
  [tr("通义灵码"), "alibaba-cloud.tongyi-lingma"],
];
const fields = ["enable", "nextEditSuggestions.enabled"];
const enabled = (value) =>
  value?.["*"] !== false || Object.values(value).includes(true);

function createConflicts(v, state, active, changed) {
  const config = () => v.workspace.getConfiguration("github.copilot");
  const installed = (id) => !!v.extensions?.getExtension(id);
  const copilot = () =>
    installed("github.copilot") || installed("github.copilot-chat");
  let { choice, saved = {} } = state.get(key) || {};
  let stopped = false,
    prompting = false,
    asked = false;
  let queue = Promise.resolve();
  const persist = () => state.update(key, { choice, saved: { ...saved } });
  const write = (field, value) =>
    config().update(field, value, v.ConfigurationTarget.Global);
  const running = () => !stopped && active() && copilot();
  const conflicts = () => {
    const cfg = config();
    return (
      enabled(cfg.get("enable")) ||
      cfg.get("nextEditSuggestions.enabled") === true
    );
  };
  function info() {
    const found = copilot();
    const others = providers
      .filter(([, ...ids]) => ids.some(installed))
      .map(([name]) => name);
    const managed = choice === true && running();
    return {
      found,
      others,
      nativeCompletion: require("./settings").nativeCompletionHost(v.env),
      linked: choice === true,
      status: !found
        ? tr("未检测到 Copilot")
        : !choice
          ? tr("各自运行")
          : !managed
            ? tr("等待 Tabloom 启用")
            : conflicts()
              ? tr("有其他设置覆盖")
              : tr("Copilot 补全已暂停"),
    };
  }

  // Only restore keys we changed, preserving later edits and absent settings.
  async function restore() {
    for (const field of fields) {
      const entry = saved[field];
      if (!entry) continue;
      const now = config().inspect(field)?.globalValue;
      if (equal(now, entry.applied)) {
        await write(field, entry.before);
      } else if (field === "enable" && now && typeof now === "object") {
        const merged = { ...now };
        for (const [lang, value] of Object.entries(entry.applied)) {
          if (now[lang] !== value) continue;
          if (Object.hasOwn(entry.before || {}, lang))
            merged[lang] = entry.before[lang];
          else delete merged[lang];
        }
        if (!equal(merged, now))
          await write(field, Object.keys(merged).length ? merged : undefined);
      }
      delete saved[field];
      await persist();
    }
  }

  async function suspend() {
    for (const field of fields) {
      const meta = config().inspect(field);
      if (!meta || saved[field]) continue;
      const before = meta.globalValue;
      const effective = config().get(field);
      if (field === "enable" ? !enabled(effective) : effective !== true)
        continue;
      const applied =
        field === "enable"
          ? Object.fromEntries(
              [
                "*",
                ...Object.keys(meta.defaultValue || {}),
                ...Object.keys(before || {}),
              ].map((lang) => [lang, false]),
            )
          : false;
      if (equal(before, applied)) continue;
      saved[field] = { before, applied };
      // Save the previous value before touching VS Code, including on crash.
      await persist();
      await write(field, applied);
    }
  }

  function ask() {
    if (
      asked ||
      prompting ||
      choice !== undefined ||
      !running() ||
      !conflicts()
    )
      return;
    asked = prompting = true;
    const yes = tr("启用联动"),
      no = tr("保持现状");
    v.window
      .showInformationMessage(
        tr(
          "Tabloom 自动补全开启时，暂停 Copilot 的行内与下一处编辑建议？作用于用户设置，暂停 Tabloom 时恢复。聊天不受影响。",
        ),
        yes,
        no,
      )
      .then((answer) => {
        if (
          !stopped &&
          choice === undefined &&
          (answer === yes || answer === no)
        )
          return setLinked(answer === yes);
      })
      .catch(report)
      .finally(() => {
        prompting = false;
      });
  }

  function editedExternally() {
    return Object.entries(saved).some(([field, entry]) => {
      const meta = config().inspect(field);
      return meta && !equal(meta.globalValue, entry.applied);
    });
  }
  async function yieldToUser() {
    choice = false;
    await persist();
    await restore();
  }
  async function reconcile() {
    if (choice && copilot() && editedExternally()) await yieldToUser();
    if (!running() || !choice) await restore();
    else {
      try {
        await suspend();
      } catch (err) {
        await yieldToUser();
        throw err;
      }
    }
    if (!stopped) {
      changed();
      ask();
    }
  }
  function report(err) {
    v.window.showErrorMessage(
      tr("Tabloom · Copilot 设置更新失败：") + err.message,
    );
  }
  function schedule(fn) {
    const next = queue.then(fn);
    queue = next.catch(() => {});
    return next;
  }
  function setLinked(value) {
    return schedule(async () => {
      if (typeof value !== "boolean" || stopped) return;
      choice = value;
      await persist();
      await reconcile();
    });
  }
  function refresh() {
    return schedule(reconcile).catch(report);
  }
  function settingsChanged() {
    return schedule(async () => {
      if (stopped) return;
      // A manual edit takes precedence over the managed settings.
      if (editedExternally()) await yieldToUser();
      changed();
      ask();
    }).catch(report);
  }
  return {
    info,
    setLinked,
    refresh,
    settingsChanged,
    shutdown() {
      stopped = true;
      return schedule(restore).catch(report);
    },
  };
}
module.exports = { createConflicts };
