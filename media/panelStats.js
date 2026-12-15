"use strict";
// Loaded in the same nonce-protected script as panel.js.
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
function renderStats(item) {
  $("stats").replaceChildren();
  document.querySelector(".metrics").hidden = !item;
  const s = item?.stats;
  const u = s?.usage;
  $("usage").textContent = u
    ? [
        tr("停键至建议就绪 P50 / P95 ") +
          (u.p50 == null ? "—" : u.p50 + " / " + u.p95 + " ms"),
        tr("采纳 ") +
          u.accepted +
          " / " +
          u.ready +
          " (" +
          (u.ready ? Math.round((u.accepted * 100) / u.ready) + "%" : "—") +
          ")",
        u.chars + tr(" 个字符"),
        tr("每次采纳的按需请求 ") +
          (u.accepted ? (u.calls / u.accepted).toFixed(2) : "—"),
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
            (r.ready
              ? " (" + Math.round((100 * r.accepted) / r.ready) + "%)"
              : ""),
          r.chars + tr(" 个字符"),
          tr("按需请求 ") + r.calls,
          "P50 / P95 " +
            (r.samples
              ? r.p50 + " / " + r.p95 + " ms (n=" + r.samples + ")"
              : "—"),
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
    [tr("非空响应"), s ? s.ok + " / " + s.count : null],
  ]) {
    const box = el("div", ""),
      num = el("strong", value ?? "—");
    if (typeof value === "number") num.append(el("small", " ms"));
    box.append(el("small", label), num);
    $("stats").append(box);
  }
}
