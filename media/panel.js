"use strict";
const vscode = acquireVsCodeApi(),
  $ = (id) => document.getElementById(id);
let profiles = [],
  active,
  id = "",
  seq = 0,
  ids = [],
  timer,
  toast,
  index = -1,
  dirty = false;
const post = (type, data) => vscode.postMessage({ type, id, seq, data });
const data = () => ({
  name: $("name").value,
  base: $("base").value,
  auth: $("auth").value,
  key: $("key").value,
  protocol: $("protocol").value,
  model: $("model").value,
  fast: $("fast").checked,
  fastModel: $("fastModel").value.trim(),
  mode: $("exact").checked ? "exact" : "base",
  modelsPath: $("modelsPath").value.trim(),
  fim: $("fim").checked && $("protocol").value === "ollama",
  compat: $("compat").checked,
});
const el = (tag, text) => {
  const x = document.createElement(tag);
  x.textContent = text;
  return x;
};
function notice(text, error = false) {
  $("notice").textContent = text;
  $("notice").classList.toggle("error", error);
  $("notice").hidden = false;
  clearTimeout(toast);
  toast = setTimeout(() => ($("notice").hidden = true), 4600);
}
function hint(text, error = false) {
  $("hint").textContent = text;
  $("hint").classList.toggle("error", error);
}
let testing = false;
const paths = {
  key: "M14 13a6 6 0 1 0-3-3L3 18v4h4v-3h3v-3h2zM16 7h.01",
  mark: "M3 5h18M7 10h10M12 10v10m5-5-5 5-5-5",
  plug: "M8 3v5m8-5v5M5 8h14v3a7 7 0 0 1-14 0zM12 18v3",
  prefs: "M3 7h4m4 0h10M3 17h10m4 0h4M7 4h4v6H7zM13 14h4v6h-4z",
  spark:
    "M10 4l2.4 6.6L19 13l-6.6 2.4L10 22l-2.4-6.6L1 13l6.6-2.4zM19 2v6m-3-3h6",
  plus: "M5 12h14M12 5v14",
  trash: "M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15m-8 4v7m4-7v7",
  refresh:
    "M21 10a9 9 0 0 0-16-4L3 9m0-6v6h6m-6 5a9 9 0 0 0 16 4l2-3m0 6v-6h-6",
  box: "M12 2 3 7v10l9 5 9-5V7zM3 7l9 5 9-5m-9 5v10M7 5l9 5",
  down: "m6 9 6 6 6-6",
  pulse: "M12 3a9 9 0 1 1-9 9 9 9 0 0 1 9-9zm-2 5 6 4-6 4z",
  ollama: "M3 4h18v13H3zM8 21h8m-4-4v4M7 9l2 2-2 2m5 0h4",
  messages: "M4 4h16v13H10l-6 4zM8 9h8m-8 4h5",
  responses: "M12 2 3 7v10l9 5 9-5V7zM3 7l9 5 9-5m-9 5v10",
  chat: "M5 5h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-8l-5 4v-4H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM8 11h.1M12 11h.1M16 11h.1",
};
function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const d = document.createElementNS(svg.namespaceURI, "path");
  d.setAttribute("d", paths[name] || paths.box);
  svg.append(d);
  return svg;
}
for (const i of document.querySelectorAll("[data-i]"))
  i.append(icon(i.dataset.i));
const pages = {
  connectionsTab: "connections",
  prefsTab: "preferences",
  smartTab: "smart",
};
for (const key of Object.keys(pages))
  $(key).onclick = () => {
    window.scrollTo(0, 0);
    for (const [btn, page] of Object.entries(pages)) {
      $(page).hidden = btn !== key;
      $(btn).setAttribute("aria-pressed", String(btn === key));
    }
  };
if (/mac/i.test(navigator.platform)) {
  $("wordKey").textContent = "⌥ + →";
  $("lineKey").textContent = "⌘ + ⌥ + →";
  $("cycleKey").textContent = "⌥ + [ / ]";
}
let defaultPrompt = "";
function counter() {
  $("counter").textContent = $("systemPrompt").value.length + " / 4000";
}
$("systemPrompt").oninput = counter;
$("restore").onclick = () => {
  $("systemPrompt").value = defaultPrompt;
  counter();
};
$("example").onclick = () => {
  $("systemPrompt").value =
    "使用项目已有的 Java 版本和 API。优先复用当前类中的字段、方法和常量。避免引入新依赖，不确定时不要猜测方法名。必要的注释使用简体中文。";
  counter();
};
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
  for (const pt of pts.slice(1)) line.lineTo(...pt);
  c.lineWidth = 4;
  c.lineJoin = "round";
  c.stroke(line);
  line.lineTo(w - 8, h);
  line.lineTo(8, h);
  line.closePath();
  const g = c.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, color);
  g.addColorStop(1, "transparent");
  c.globalAlpha = 0.2;
  c.fillStyle = g;
  c.fill(line);
  c.globalAlpha = 1;
  c.fillStyle = color;
  c.beginPath();
  c.arc(...pts.at(-1), 6, 0, 2 * Math.PI);
  c.fill();
  canvas.title =
    "最近 " + values.length + " 次非空响应 · " + min + "–" + max + " ms";
}
let speedId = "";
function timing(row) {
  const ms = (t) => (t == null ? "—" : t + " ms");
  return (
    "响应头 " +
    ms(row.headers) +
    " · 首字 " +
    ms(row.first) +
    " · 总计 " +
    ms(row.ms)
  );
}
function speedUI(item) {
  $("speed").disabled = !speedId && (dirty || !item || testing);
  $("speed").textContent = speedId ? "停止测速" : "模型测速";
  const target = (item?.fast && item.fastModel) || item?.model;
  $("speedTarget").textContent = dirty
    ? "保存后测速"
    : target
      ? target + " · 最多 3 次请求"
      : "";
}
function render() {
  const item = profiles.find((p) => p.id === id);
  $("count").textContent = profiles.length;
  $("current").textContent = dirty
    ? "未保存"
    : item && id === active
      ? "当前使用"
      : "";
  $("current").classList.toggle("draft", dirty);
  $("profiles").replaceChildren();
  $("savedHeading").hidden = !profiles.length;
  $("profiles").hidden = !profiles.length;
  $("starters").hidden = profiles.length > 0;
  for (const p of profiles) {
    const btn = el("button", "");
    btn.className = "entry" + (p.id === id ? " active" : "");
    btn.setAttribute("aria-pressed", String(p.id === id));
    const symbol = el("span", "");
    symbol.className = "symbol " + p.protocol;
    symbol.append(icon(p.protocol));
    const text = el("span", "");
    text.append(el("strong", p.name), el("small", p.model));
    btn.append(symbol, text);
    btn.title = p.name + " · " + p.model;
    if (p.id === active) {
      const dot = el("span", "");
      dot.className = "dot";
      dot.title = "当前使用";
      btn.append(dot);
    }
    btn.onclick = () => {
      $("connectionsTab").click();
      if (p.id !== id) edit(p);
    };
    $("profiles").append(btn);
  }
  $("remove").hidden = $("test").hidden = !item;
  $("use").hidden = !item || id === active || dirty;
  $("test").disabled = dirty || testing || !!speedId;
  $("test").title = dirty ? "请先保存修改" : "调用模型，可能计费";
  $("stats").replaceChildren();
  document.querySelector(".metrics").hidden = !item;
  const s = item?.stats;
  speedUI(item);
  const problem = s?.failure;
  $("lastFailure").hidden = !problem;
  $("lastFailure").textContent = problem
    ? "最近失败 · " +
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
      ? "全部模型"
      : item.model
    : "";
  plot(s?.series || []);
  for (const [label, value] of [
    ["首字均值", s?.first],
    ["平均耗时", s?.avg],
    ["P95 耗时", s?.p95],
    ["非空响应", s ? s.ok + " / " + s.count : null],
  ]) {
    const box = el("div", ""),
      num = el("strong", value ?? "—");
    if (typeof value === "number") num.append(el("small", " ms"));
    box.append(el("small", label), num);
    $("stats").append(box);
  }
}
function sync() {
  const type = $("protocol").value;
  $("fastField").hidden = !$("fast").checked;
  $("secret").hidden = $("auth").value === "无认证";
  $("fimBox").hidden = type !== "ollama";
  $("compatBox").hidden = !["responses", "chat"].includes(type);
  $("base").placeholder =
    type === "ollama" ? "http://127.0.0.1:11434" : "https://example.com/v1";
}
function cancel() {
  seq++;
  post("cancel");
  clearTimeout(timer);
  ids = [];
  $("modelChoices").replaceChildren();
  $("modelCount").textContent = "";
  hint("");
  hide();
  $("fetch").disabled = false;
}
function clearSpeed() {
  if (speedId) post("stopSpeed");
  speedId = "";
  $("speedReport").replaceChildren();
}
function edit(p) {
  clearSpeed();
  cancel();
  dirty = false;
  id = p?.id || "";
  $("connection").reset();
  document.querySelector("details").open = false;
  $("key").value = "";
  for (const k of ["name", "auth", "protocol", "base", "modelsPath", "model"])
    if (p?.[k]) $(k).value = p[k];
  $("fast").checked = !!p?.fast;
  $("fastModel").value = p?.fastModel || "";
  $("exact").checked = p?.mode === "exact";
  $("compat").checked = !!p?.compat;
  $("fim").checked = !!p?.fim;
  $("title").textContent = p ? "编辑连接" : "新建连接";
  $("key").placeholder = p?.hasKey ? "留空沿用" : "输入 API Key";
  hint(p?.hasQuery ? "地址含参数，请用快速配置" : "");
  sync();
  render();
  if (p && !p.hasQuery) queue();
}
function queue() {
  cancel();
  const d = data();
  if (
    !d.base.trim() ||
    !$("base").validity.valid ||
    (!d.key && d.auth !== "无认证" && !id)
  )
    return;
  timer = setTimeout(fetchList, 500);
}
function fetchList() {
  cancel();
  $("fetch").disabled = true;
  hint("加载中…");
  post("models", data());
}
function hide() {
  $("results").hidden = true;
  $("model").setAttribute("aria-expanded", "false");
  index = -1;
}
function show(all = false) {
  const box = $("results"),
    query = all ? "" : $("model").value.toLowerCase();
  box.replaceChildren();
  index = -1;
  for (const key of ids
    .filter((k) => k.toLowerCase().includes(query))
    .slice(0, 200)) {
    const b = el("button", key);
    b.type = "button";
    b.setAttribute("role", "option");
    b.setAttribute("aria-selected", String(key === $("model").value));
    b.onmousedown = (e) => e.preventDefault();
    b.onclick = () => {
      $("model").value = key;
      clearSpeed();
      dirty = true;
      render();
      hide();
    };
    box.append(b);
  }
  box.hidden = !box.childElementCount;
  const rect = $("model").getBoundingClientRect();
  box.classList.toggle(
    "above",
    innerHeight - rect.bottom < 220 && rect.top > 230,
  );
  $("model").setAttribute("aria-expanded", String(!box.hidden));
}
$("model").onfocus = () => show(true);
$("model").onclick = () => show(true);
$("model").oninput = () => show();
$("model").onblur = () =>
  setTimeout(() => {
    if (!$("results").contains(document.activeElement)) hide();
  }, 140);
$("model").onkeydown = (e) => {
  const box = $("results");
  if (e.key === "Escape") {
    hide();
    return;
  }
  if (e.key === "Enter" && index >= 0) {
    e.preventDefault();
    box.children[index].click();
    return;
  }
  if (!["ArrowDown", "ArrowUp"].includes(e.key)) return;
  e.preventDefault();
  if (box.hidden) show(true);
  const n = box.childElementCount;
  if (!n) return;
  index = (index + (e.key === "ArrowDown" ? 1 : -1) + n) % n;
  [...box.children].forEach((b, i) =>
    b.classList.toggle("focused", i === index),
  );
  box.children[index].scrollIntoView({ block: "nearest" });
};
$("connection").oninput = (ev) => {
  dirty = true;
  clearSpeed();
  speedUI();
  $("test").disabled = true;
  $("use").hidden = true;
  $("current").textContent = "未保存";
  $("current").classList.add("draft");
  if (ev.target.id === "base" && $("key").value) {
    $("key").value = "";
  }
  if (
    ["base", "key", "modelsPath", "auth", "protocol", "exact"].includes(
      ev.target.id,
    )
  )
    cancel();
  if (ev.target.id === "base" && id && $("auth").value !== "无认证")
    hint("请重新输入密钥");
};
$("fast").onchange = sync;
$("protocol").onchange = () => {
  const t = $("protocol").value;
  $("auth").value =
    t === "messages" ? "x-api-key" : t === "ollama" ? "无认证" : "Bearer";
  $("key").value = "";
  $("key").placeholder = "输入 API Key";
  $("model").value = "";
  $("fastModel").value = "";
  $("exact").checked = false;
  $("modelsPath").value = "";
  if (t === "ollama") $("base").value = "http://127.0.0.1:11434";
  else if ($("base").value.startsWith("http://127.0.0.1:11434"))
    $("base").value = "";
  sync();
  queue();
};
// Use the same protocol defaults as the dropdown. Never replace an edited connection.
for (const button of $("starters").querySelectorAll("button")) {
  button.onclick = () => {
    $("connectionsTab").click();
    const protocol = $("protocol");
    if (protocol.value !== button.dataset.protocol) {
      if (
        $("key").value ||
        $("model").value ||
        $("modelsPath").value ||
        $("exact").checked ||
        ($("base").value && $("base").value !== "http://127.0.0.1:11434")
      ) {
        protocol.focus();
        hint("已有输入，请在接口协议中切换");
        return;
      }
      protocol.value = button.dataset.protocol;
      protocol.dispatchEvent(new Event("input", { bubbles: true }));
      protocol.dispatchEvent(new Event("change", { bubbles: true }));
    }
    $(protocol.value === "ollama" ? "model" : "base").focus();
  };
}
$("auth").onchange = () => {
  $("key").value = "";
  sync();
  queue();
};
for (const k of ["base", "key", "modelsPath", "exact"]) $(k).onchange = queue;
$("key").onpaste = () => setTimeout(queue, 0);
$("base").onpaste = () => setTimeout(queue, 0);
$("fetch").onclick = fetchList;
$("connection").onsubmit = (e) => {
  e.preventDefault();
  cancel();
  post("save", data());
};
$("add").onclick = () => {
  $("connectionsTab").click();
  edit();
  $("name").focus();
};
$("use").onclick = () => post("switch");
$("remove").onclick = () => post("delete");
$("speed").onclick = () => {
  if (speedId) return post("stopSpeed");
  speedId = id;
  $("speedReport").textContent = "测速中 · 0 / 3";
  render();
  post("speed");
};
$("test").onclick = () => {
  testing = true;
  render();
  post("test");
  notice("测试中…");
};
$("forget").onclick = () => post("forget");
const prefs = [];
for (const name of ["prefs", "smartForm"]) {
  const fields = Array.from(
    $(name).querySelectorAll("input:not(#copilotLink),select,textarea"),
  );
  prefs.push(...fields);
  $(name).onsubmit = (e) => {
    e.preventDefault();
    post(
      "prefs",
      Object.fromEntries(
        fields.map((f) => [
          f.id,
          f.type === "checkbox"
            ? f.checked
            : f.type === "number" || f.id === "candidates"
              ? Number(f.value)
              : f.value,
        ]),
      ),
    );
  };
}
function costs() {
  $("extra").hidden = Number($("candidates").value) <= 1;
}
$("candidates").onchange = costs;
$("copilotLink").onchange = () => {
  $("copilotLink").disabled = true;
  post("copilotLink", $("copilotLink").checked);
};
function renderConflicts({ linked, found, status, others }) {
  $("copilotLink").checked = linked;
  $("copilotLink").disabled = !found && !linked;
  $("copilotStatus").textContent = status;
  $("otherProviders").hidden = !others.length;
  $("otherProviders").textContent = "其他补全扩展：" + others.join("、");
}
let initialized = false;
window.addEventListener("message", ({ data: m }) => {
  if (m.type === "speedResult") {
    if (!speedId || m.id !== speedId) return;
    const box = $("speedReport");
    if (m.done != null) {
      box.textContent = "测速中 · " + m.done + " / 3";
      return;
    }
    speedId = "";
    box.replaceChildren();
    if (m.result) {
      m.result.rows.forEach((row, i) =>
        box.append(
          el(
            "div",
            i + 1 + " · " + timing(row) + (row.error ? " · " + row.error : ""),
          ),
        ),
      );
      box.append(el("p", m.result.advice));
    }
    render();
    return;
  }
  if (m.source === "speed") {
    clearSpeed();
    render();
  }
  if (m.type === "tested" || m.source === "test") {
    testing = false;
    render();
  }
  if (m.type === "init" || m.type === "update") {
    $("host").hidden = !m.host;
    $("host").textContent = m.host || "";
    if (m.conflicts) renderConflicts(m.conflicts);
    profiles = m.profiles;
    active = m.active;
    if (m.type === "init") {
      if (!initialized) {
        initialized = true;
        defaultPrompt = m.defaultPrompt || "";
        for (const f of prefs)
          f[f.type === "checkbox" ? "checked" : "value"] = m.prefs[f.id];
        if (!$("systemPrompt").value) $("systemPrompt").value = defaultPrompt;
        counter();
        costs();
      }
      edit(profiles.find((p) => p.id === active) || profiles[0]);
    } else render();
  } else if (m.type === "models" && m.seq === seq) {
    ids = m.ids;
    $("modelChoices").replaceChildren(
      ...ids.slice(0, 500).map((value) => new Option(value, value)),
    );
    $("fetch").disabled = false;
    hint("");
    $("modelCount").textContent = "（" + ids.length + "）";
    if (document.activeElement === $("model")) show();
  } else if (m.type === "error" && m.source === "models") {
    if (m.seq !== seq) return;
    $("fetch").disabled = false;
    hint(m.text + "，可手填 ID", true);
  } else if (m.type === "notice" || m.type === "error")
    notice(m.text, m.type === "error");
});
new MutationObserver(() => render()).observe(document.body, {
  attributes: true,
  attributeFilter: ["class", "style", "data-vscode-theme-id"],
});
post("ready");
