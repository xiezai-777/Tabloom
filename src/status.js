"use strict";
const { tr } = require("./locale");
const { isFim } = require("./modes");
const { latencyColor } = require("./visual");
function statusView(v, subscriptions, conn, metrics, effects, names) {
  const w = v.window;
  let failure = "";
  const latency = w.createStatusBarItem(v.StatusBarAlignment.Right, 51.5);
  latency.command = "tabloom.menu";
  let busy = false;
  function waiting(signal) {
    if (!effects.enabled || signal.aborted) return;
    const timer = setTimeout(() => {
      busy = signal;
      render();
    }, 150);
    function stop() {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      if (busy === signal) {
        busy = false;
        render();
      }
    }
    signal.addEventListener("abort", stop, { once: true });
    return stop;
  }
  const status = w.createStatusBarItem(v.StatusBarAlignment.Right, 51);
  status.command = "tabloom.menu";
  function render() {
    const stat = conn.profile && metrics.get(conn.profile);
    const title = !conn.profile
      ? tr("配置")
      : conn.paused
        ? tr("暂停")
        : failure
          ? tr("请求失败")
          : (isFim(conn.profile) ? "FIM" : "Chat") +
            " · " +
            conn.profile.name.slice(0, 17) +
            (!effects.enabled && stat.last != null
              ? " · " + stat.last + " ms"
              : "");
    status.text =
      (failure
        ? "$(warning)"
        : busy && effects.enabled
          ? effects.motion
            ? "$(loading~spin)"
            : "$(loading)"
          : "$(code)") +
      " Tabloom " +
      title;
    status.tooltip = conn.profile
      ? [
          (isFim(conn.profile) ? "FIM" : names[conn.profile.protocol]) +
            " · " +
            conn.profile.model,
          ...metrics.compare(),
          tr("本次会话最近 ") +
            stat.count +
            tr(" 次 · 平均 ") +
            (stat.avg ?? "—") +
            " ms · P95 " +
            (stat.p95 ?? "—") +
            " ms",
          stat.recent?.model && stat.recent.model !== conn.profile.model
            ? tr("最近使用 ") + stat.recent.model
            : "",
          failure,
        ]
          .filter(Boolean)
          .join("\n")
      : tr("点击配置连接");
    status.show();
    if (effects.enabled && !conn.paused && !failure && stat?.last != null) {
      latency.text = String(stat.last).padStart(5, "\u2007") + " ms";
      latency.color = new v.ThemeColor(latencyColor(stat.last));
      // Keep a readable text equivalent even on low-contrast status bars.
      latency.tooltip =
        stat.last +
        " ms · " +
        (stat.last > 1500
          ? tr("较慢")
          : stat.last >= 800
            ? tr("中等")
            : tr("较快")) +
        "\n" +
        status.tooltip;
      latency.show();
    } else latency.hide();
  }

  subscriptions.push(status, latency);
  return {
    render,
    waiting,
    get failure() {
      return failure;
    },
    set failure(value) {
      failure = value;
    },
  };
}
module.exports = { statusView };
