"use strict";
// Loaded in the same nonce-protected script as panel.js.
const MIN_RATE_SAMPLES = 3;

function plot(values) {
  const canvas = $("chart"),
    has = values.length > 1;
  canvas.hidden = !has;
  $("empty").hidden = has;
  if (!has) return;
  const c = canvas.getContext("2d"),
    { width: w, height: h } = canvas;
  const color = getComputedStyle(document.body)
    .getPropertyValue("--chart")
    .trim();
  c.clearRect(0, 0, w, h);
  c.strokeStyle = color;
  c.lineWidth = 1;
  c.globalAlpha = 0.18;
  for (const y of [16, h / 2, h - 12]) {
    c.beginPath();
    c.moveTo(0, y);
    c.lineTo(w, y);
    c.stroke();
  }
  c.globalAlpha = 1;
  const min = Math.min(...values),
    max = Math.max(...values),
    diff = Math.max(max - min, 10);
  const pts = values.map((v, n) => [
    8 + (n * (w - 16)) / (values.length - 1),
    h / 2 - ((v - (max + min) / 2) * (h - 44)) / diff,
  ]);
  const line = new Path2D();
  line.moveTo(...pts[0]);
  for (let i = 1; i < pts.length; i++) {
    const [x, y] = pts[i],
      [prevX, prevY] = pts[i - 1];
    const mid = (prevX + x) / 2;
    if (effects) line.bezierCurveTo(mid, prevY, mid, y, x, y);
    else line.lineTo(x, y);
  }
  if (effects) {
    const area = new Path2D(line);
    area.lineTo(pts.at(-1)[0], h);
    area.lineTo(pts[0][0], h);
    area.closePath();
    const fill = c.createLinearGradient(0, 0, 0, h);
    fill.addColorStop(0, color);
    fill.addColorStop(1, "transparent");
    c.fillStyle = fill;
    c.globalAlpha = 0.24;
    c.fill(area);
    c.globalAlpha = 1;
  }
  c.lineWidth = 4;
  c.lineJoin = "round";
  c.stroke(line);
  c.fillStyle = color;
  c.beginPath();
  c.arc(...pts.at(-1), 6, 0, 2 * Math.PI);
  c.fill();
  canvas.title =
    tr("最近 ") +
    values.length +
    tr(" 次非空响应 · ") +
    min +
    "–" +
    max +
    " ms";
}

function formatLatency(s) {
  if (!s || !s.ok || s.avg == null) return tr("暂无数据");
  return s.avg + " ms";
}

function renderMeter(m) {
  $("meterBox").hidden = !m;
  if (!m) return;
  const count = m.inline + m.next + m.checks;
  const priced = m.reported + m.estimated - m.unpriced;
  $("meterCount").textContent = String(count);
  const lookups = m.cache + m.inline;
  $("meterHits").textContent = String(m.cache) +
    (lookups ? " · " + Math.round(100 * m.cache / lookups) + "%" : "");
  $("meterCost").textContent = priced
    ? (m.unpriced || m.incomplete ? tr("部分 ") : "") +
      (m.cost > 0 && m.cost < 0.0001 ? "<¥0.0001" : "≈¥" + m.cost.toFixed(4))
    : m.unpriced ? tr("未定价") : "—";
  $("meterSplit").textContent = [
    tr("行内补全 ") + m.inline, tr("下一处编辑 ") + m.next,
    tr("连接测试与测速 ") + m.checks, tr("未完成 ") + m.incomplete,
    tr("未定价 ") + m.unpriced,
  ].join(" · ");
  $("meterTokens").textContent = [
    tr("输入 / 输出 Token ") + m.input + " / " + m.output,
    tr("其中缓存输入 ") + m.cached, tr("服务商回报 ") + m.reported,
    tr("本地估算 ") + m.estimated, tr("行内空响应 ") + (m.empty || 0),
    ...(priced >= 10 ? [tr("每千次已定价请求约 ¥") + (1000 * m.cost / priced).toFixed(3)] : []),
  ].join(" · ");
}

function renderStats(item) {
  $("stats").replaceChildren();
  const s = item?.stats;
  renderMeter(s?.meter);
  const u = s?.usage;
  const today = s?.today || u || { ready: 0, accepted: 0, chars: 0 };

  $("todayAccepted").textContent = String(today.accepted || 0);
  $("todayRate").textContent =
    today.ready >= MIN_RATE_SAMPLES
      ? Math.round((today.accepted * 100) / today.ready) + "%"
      : tr("暂无数据");
  $("todayChars").textContent = (today.chars || 0) + " " + tr("字");

  $("usage").textContent = u
    ? [
        tr("停键至建议就绪 P50 / P95 ") +
          (u.p50 == null ? tr("暂无数据") : u.p50 + " / " + u.p95 + " ms"),
        tr("采纳 ") +
          u.accepted +
          " / " +
          u.ready +
          (u.ready >= MIN_RATE_SAMPLES
            ? " (" + Math.round((u.accepted * 100) / u.ready) + "%)"
            : " (" + tr("暂无数据") + ")"),
        u.chars + tr(" 个字符"),
        tr("每次采纳的按需请求 ") +
          (u.accepted ? (u.calls / u.accepted).toFixed(2) : tr("暂无数据")),
      ].join("  ·  ")
    : "";

  const scenes = {
    auto: tr("自动补全"),
    manual: tr("手动补全"),
    comment: tr("注释续写"),
    code: tr("注释生成代码"),
  };
  $("history").hidden = !s?.history?.length;
  $("breakdown").replaceChildren(
    ...(s?.history || []).map((r) =>
      el(
        "p",
        [
          r.model,
          scenes[r.scene],
          tr("采纳 ") +
            r.accepted +
            "/" +
            r.ready +
            (r.ready >= MIN_RATE_SAMPLES
              ? " (" + Math.round((100 * r.accepted) / r.ready) + "%)"
              : ""),
          r.chars + tr(" 个字符"),
          tr("按需请求 ") + r.calls,
          "P50 / P95 " +
            (r.samples
              ? r.p50 + " / " + r.p95 + " ms (n=" + r.samples + ")"
              : tr("暂无数据")),
        ].join(" · "),
      ),
    ),
  );
  const problem = s?.failure;
  $("lastFailure").hidden = !problem;
  $("lastFailure").textContent = problem
    ? tr("最近失败 · ") +
      problem.protocol +
      " · " +
      problem.model +
      " · " +
      problem.error +
      " · " +
      timing(problem)
    : "";
  $("subject").textContent = item
    ? item.fast && item.fastModel
      ? tr("全部模型")
      : item.model
    : "";
  plot(s?.series || []);
  for (const [label, value] of [
    [tr("首字均值"), s?.first],
    [tr("平均耗时"), s?.avg],
    [tr("P95 耗时"), s?.p95],
    [tr("非空响应"), s && s.count ? s.ok + " / " + s.count : null],
  ]) {
    const box = el("div", ""),
      num = el("strong", value ?? tr("暂无数据"));
    if (typeof value === "number") num.append(el("small", " ms"));
    box.append(el("small", label), num);
    $("stats").append(box);
  }
}
