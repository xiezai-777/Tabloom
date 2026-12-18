"use strict";
// Provider setup form, presets, model combobox, inline confirmation and status bar.

const useFim = () =>
  ["chat", "ollama"].includes($("protocol").value) && $("mode").value === "fim";

const data = () => ({
  name: $("name").value,
  base: $("base").value,
  auth: $("auth").value,
  key: $("key").value,
  protocol: $("protocol").value,
  model: $("model").value,
  fast: $("fast").checked,
  fastModel: $("fastModel").value.trim(),
  mode: useFim() ? "fim" : "chat",
  addressMode: $("exact").checked ? "exact" : "base",
  modelsPath: $("modelsPath").value.trim(),
  fim:
    useFim() &&
    ($("protocol").value === "chat" && $("fim").value !== "standard"
      ? $("fim").value
      : true),
  compat: $("compat").checked,
});

const localHelp = () =>
  tr("请启动 Ollama，检查 11434 端口，并用 ollama list 确认已安装模型。不会切换到远程。");

function speedUI(item) {
  $("speed").disabled = !speedId && (dirty || !item || testing);
  $("speed").textContent = speedId ? tr("停止测速") : tr("模型测速");
  const targetModel = (item?.fast && item.fastModel) || item?.model;
  $("speedTarget").textContent = dirty
    ? tr("保存后测速")
    : targetModel
      ? targetModel + tr(" · 最多 3 次请求")
      : "";
}

function renderStatus() {
  const current = profiles.find((p) => p.id === active);
  const errorText = lastFailure || current?.stats?.failure?.error || "";
  const dot = $("statusDot");
  const badge = $("statusBadge");

  if (!current) {
    dot.className = "statusDot idle";
    badge.className = "badge";
    badge.textContent = tr("未配置");
    $("statusModel").textContent = tr("尚未配置供应商");
    $("statusConn").textContent = tr("选择服务商即可开始");
    $("statusLatency").textContent = tr("暂无数据");
  } else if (paused) {
    dot.className = "statusDot paused";
    badge.className = "badge warn";
    badge.textContent = tr("已暂停");
    $("statusModel").textContent = current.name + " · " + current.model;
    $("statusConn").textContent = tr("已暂停");
    $("statusLatency").textContent = formatLatency(current.stats);
  } else if (errorText) {
    dot.className = "statusDot error";
    badge.className = "badge err";
    badge.textContent = tr("连接失败");
    $("statusModel").textContent = current.name + " · " + current.model;
    $("statusConn").textContent = tr("请求异常");
    $("statusLatency").textContent = formatLatency(current.stats);
  } else {
    dot.className = "statusDot ok";
    badge.className = "badge ok";
    badge.textContent = tr("运行中");
    $("statusModel").textContent = current.name + " · " + current.model;
    $("statusConn").textContent = current.mode === "fim" ? "FIM" : "Chat";
    $("statusLatency").textContent = formatLatency(current.stats);
  }

  $("pauseToggle").hidden = !current;
  $("pauseToggle").textContent = paused ? tr("恢复") : tr("暂停");

  $("statusError").hidden = !errorText;
  $("statusErrorText").textContent = errorText;

  if (!connToggledByUser) connOpen = !current || dirty;
  $("connectionPanel").hidden = !connOpen;
  $("toggleConn").textContent = connOpen ? tr("收起配置") : tr("供应商配置");
}

function sync() {
  const type = $("protocol").value;
  $("fastField").hidden = !$("fast").checked;
  $("secret").hidden = $("auth").value === "无认证";
  $("modeBox").hidden = !["chat", "ollama"].includes(type);
  $("fimBox").hidden = type !== "chat" || !useFim();
  $("compatBox").hidden = useFim() || !["responses", "chat"].includes(type);
  $("base").placeholder =
    type === "ollama" ? "http://127.0.0.1:11434" : "https://example.com/v1";
}

function closeCheck() {
  confirmation = undefined;
  $("addressCheck").hidden = true;
  $("connectionActions").hidden = false;
}

let autoFim = false, probing = false, nativeFim = false;
function localBase() {
  return /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test($("base").value.trim());
}
function detectLocalFim() {
  if (!autoFim || !$("model").value.trim() || $("exact").checked ||
      $("auth").value !== "无认证") return;
  if (!localBase() || !$("base").validity.valid) return;
  cancel(true);
  $("mode").value = "chat";
  sync();
  probing = $("saveConnection").disabled = true;
  hint(tr("正在用内置样例检测 FIM，不发送项目代码…"));
  const { base, protocol, model, auth, addressMode } = data();
  post("detectFim", { base, protocol, model, auth, addressMode,
    fimHint: nativeFim ? "infill" : "" });
}

function cancel(keepModels = false) {
  probing = $("saveConnection").disabled = false;
  closeCheck();
  seq++;
  post("cancel");
  clearTimeout(timer);
  if (!keepModels) {
    ids = [];
    $("modelChoices").replaceChildren();
    $("modelCount").textContent = "";
  }
  hint("");
  hide();
  $("fetch").disabled = false;
}

function clearSpeed() {
  if (speedId) post("stopSpeed");
  speedId = "";
  $("speedReport").replaceChildren();
}

function target() {
  const { base, protocol, auth, mode, addressMode, modelsPath, fim } = data();
  return JSON.stringify([
    base.trim(),
    protocol,
    auth,
    mode,
    addressMode,
    modelsPath,
    fim,
  ]);
}

function edit(p) {
  $("test").classList.toggle("passed", false);
  clearSpeed();
  cancel();
  dirty = false;
  id = p?.id || "";
  $("connection").reset?.();
  if ($("connAdvanced")) $("connAdvanced").open = false;
  $("key").value = "";
  for (const k of ["name", "auth", "protocol", "base", "modelsPath", "model"])
    if (p?.[k]) $(k).value = p[k];
  $("fast").checked = !!p?.fast;
  $("fastModel").value = p?.fastModel || "";
  $("exact").checked = (p?.addressMode || p?.mode) === "exact";
  $("compat").checked = !!p?.compat;
  $("mode").value = !p || p.mode === "fim" || p.fim ? "fim" : "chat";
  $("fim").value = typeof p?.fim === "string" ? p.fim : "standard";
  nativeFim = p?.fim === "infill";
  autoFim = !!p && localBase() && ["chat", "ollama"].includes(p.protocol);
  preset = undefined;
  $("title").textContent = p ? tr("编辑供应商配置") : tr("新建供应商配置");
  $("key").placeholder = p?.hasKey ? tr("留空沿用") : tr("输入 Key");
  hint(p?.hasQuery ? tr("地址含参数，请用快速配置") : "");
  sync();
  render();
  trustedTarget = p && !p.hasQuery ? target() : undefined;
  if (trustedTarget) queue();
}

function sameOrigin(saved) {
  try {
    return new URL(saved.base).origin === new URL($("base").value).origin;
  } catch {
    return false;
  }
}

function canReuseKey() {
  const saved = profiles.find((p) => p.id === id);
  if (
    !saved?.hasKey ||
    saved.auth !== $("auth").value ||
    saved.protocol !== $("protocol").value
  )
    return false;
  return sameOrigin(saved);
}

function queue() {
  cancel();
  const d = data();
  if (
    !d.base.trim() ||
    !$("base").validity.valid ||
    (!d.key && d.auth !== "无认证" && !canReuseKey())
  )
    return;
  if (trustedTarget !== target()) {
    const saved = profiles.find((p) => p.id === id);
    if (saved && sameOrigin(saved)) hint(tr("地址已修改，保存后生效"));
    else hint(tr("地址未确认，请先保存确认或手动刷新模型"), !!saved);
    return;
  }
  timer = setTimeout(() => fetchList(false), 500);
}

function fetchList(manual) {
  if (!manual && trustedTarget !== target()) return;
  cancel();
  $("fetch").disabled = true;
  if (manual) hint(tr("加载中…"));
  vscode.postMessage({ type: "models", id, seq, manual, data: data() });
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
      $("test").classList.toggle("passed", false);
      dirty = true;
      render();
      hide();
      detectLocalFim();
    };
    box.append(b);
  }
  box.hidden = !box.childElementCount;
  const rect = $("model").getBoundingClientRect?.();
  if (rect) {
    box.classList.toggle(
      "above",
      innerHeight - rect.bottom < 220 && rect.top > 230,
    );
  }
  $("model").setAttribute("aria-expanded", String(!box.hidden));
}

function applyPreset(d) {
  const protocol = $("protocol");
  const unchanged = preset && JSON.stringify(data()) === preset;
  if (
    !unchanged &&
    (dirty ||
      $("key").value ||
      $("model").value ||
      $("modelsPath").value ||
      $("exact").checked ||
      ($("base").value && $("base").value !== "http://127.0.0.1:11434"))
  ) {
    hint(tr("已有输入，请在协议中切换"));
    protocol.focus();
    return false;
  }
  $("fast").checked = false;
  protocol.value = d.protocol;
  protocol.dispatchEvent?.(new Event("input", { bubbles: true }));
  protocol.onchange();
  $("mode").value = d.mode || "chat";
  if (d.protocol !== "ollama") $("base").value = d.base || "";
  autoFim = !!d.local || d.protocol === "ollama";
  nativeFim = d.local === "8080";
  $("compat").checked = !!d.local;
  if (d.local) {
    $("base").value = "http://127.0.0.1:" + d.local + "/v1";
    $("auth").value = "无认证";
    if (nativeFim) $("fim").value = "infill";
  }
  $("model").value = d.model || "";
  $("modelsPath").value = d.list || "";
  preset = JSON.stringify(data());
  dirty = false;
  sync();
  if (autoFim) fetchList(true);
  else queue();
  $(autoFim ? "model" : d.base ? "key" : "base").focus();
  return true;
}

$("cancelAddress").onclick = () => cancel();
$("approveAddress").onclick = () => {
  if (!confirmation) return;
  const { action, token } = confirmation;
  closeCheck();
  vscode.postMessage({
    type: action,
    id,
    seq,
    token,
    manual: true,
    data: data(),
  });
};

$("model").onfocus = () => show(true);
$("model").onclick = () => show(true);
$("model").oninput = () => {
  if (probing) cancel(true);
  show();
};
$("model").onchange = detectLocalFim;
$("model").onblur = () =>
  setTimeout(() => {
    if (!$("results").contains?.(document.activeElement)) hide();
  }, 140);
$("model").onkeydown = (e) => {
  const box = $("results");
  if (e.key === "Escape") return hide();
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
  box.children[index].scrollIntoView?.({ block: "nearest" });
};

$("connection").oninput = (ev) => {
  if (confirmation) cancel();
  $("test").classList.toggle("passed", false);
  dirty = true;
  clearSpeed();
  speedUI();
  $("test").disabled = true;
  $("use").hidden = true;
  $("current").textContent = tr("未保存");
  $("current").classList.add?.("draft");
  if (autoFim && ["base", "auth", "exact"].includes(ev.target.id)) {
    $("mode").value = "chat";
    sync();
  }
  if (ev.target.id === "base" && $("key").value) $("key").value = "";
  if (
    [
      "base",
      "key",
      "modelsPath",
      "auth",
      "protocol",
      "mode",
      "fim",
      "exact",
    ].includes(ev.target.id)
  )
    cancel();
  if (
    ["base", "protocol", "auth"].includes(ev.target.id) &&
    id &&
    $("auth").value !== "无认证"
  ) {
    const reuse = canReuseKey();
    $("key").placeholder = reuse ? tr("留空沿用") : tr("输入 Key");
    const saved = profiles.find((p) => p.id === id);
    if (!reuse) hint(tr("请重新输入密钥"), !!saved && !sameOrigin(saved));
    else if (target() !== trustedTarget) hint(tr("地址已修改，保存后生效"));
  }
};

$("fast").onchange = sync;
$("mode").onchange = $("fim").onchange = () => {
  autoFim = false;
  sync();
  queue();
};
$("protocol").onchange = () => {
  autoFim = false;
  nativeFim = false;
  const t = $("protocol").value;
  $("mode").value = t === "chat" ? "fim" : "chat";
  $("fim").value = "standard";
  $("auth").value =
    t === "messages" ? "x-api-key" : t === "ollama" ? "无认证" : "Bearer";
  $("key").value = "";
  $("key").placeholder = tr("输入 Key");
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

$("discover").onclick = () => {
  $("discover").disabled = true;
  $("localResult").hidden = false;
  $("localResult").textContent = tr("加载中…");
  post("discover");
};
for (const button of $("starters").querySelectorAll("[data-protocol]")) {
  button.onclick = () => applyPreset(button.dataset);
}
$("auth").onchange = () => {
  $("key").value = "";
  sync();
  queue();
};
for (const k of ["base", "key", "modelsPath", "exact"]) $(k).onchange = queue;
$("key").onpaste = () => setTimeout(queue, 0);
$("base").onpaste = () => setTimeout(queue, 0);
$("fetch").onclick = () => fetchList(true);
$("connection").onsubmit = (e) => {
  e.preventDefault();
  if (probing) return;
  cancel();
  post("save", data());
};

$("toggleConn").onclick = () => {
  connToggledByUser = true;
  connOpen = !connOpen;
  renderStatus();
};
$("repairConn").onclick = () => {
  connToggledByUser = true;
  connOpen = true;
  const current = profiles.find((p) => p.id === active);
  if (current && current.id !== id) edit(current);
  else renderStatus();
  $("key").focus();
};
$("retryTest").onclick = () => {
  const current = profiles.find((p) => p.id === active);
  if (!current) return;
  testing = true;
  render();
  vscode.postMessage({ type: "test", id: current.id, seq });
  notice(tr("测试中…"));
};
$("pauseToggle").onclick = () => post("togglePause");
$("dismissReady").onclick = () => {
  $("readyBanner").hidden = true;
};
$("add").onclick = () => {
  connToggledByUser = true;
  connOpen = true;
  edit();
  $("base").focus();
};
$("use").onclick = () => post("switch");
$("remove").onclick = () => post("delete");
$("speed").onclick = () => {
  if (speedId) return post("stopSpeed");
  const current =
    profiles.find((p) => p.id === active) || profiles.find((p) => p.id === id);
  if (!current) return;
  speedId = current.id;
  $("speedReport").textContent = tr("测速中 · 0 / 3");
  render();
  vscode.postMessage({ type: "speed", id: current.id, seq });
};
$("test").onclick = () => {
  $("test").classList.toggle("passed", false);
  testing = true;
  render();
  post("test");
  notice(tr("测试中…"));
};
