"use strict";
// Control panel entry point: icon hydration, render orchestration and host messages.

for (const i of document.querySelectorAll("[data-i]"))
  i.append(icon(i.dataset.i));

for (const btn of document.querySelectorAll("[data-doc]")) {
  btn.onclick = () => post("openDocs", btn.dataset.doc);
}

if (/mac/i.test(navigator.platform)) {
  $("triggerKey").textContent = "Cmd+Alt+Space";
  $("nextKey").textContent = "Cmd+Alt+N";
  $("lineKey").textContent = "⌘+⌥+→";
}

function render() {
  const item = profiles.find((p) => p.id === id);
  const current = profiles.find((p) => p.id === active) || item;
  $("count").textContent = profiles.length ? "(" + profiles.length + ")" : "";
  $("current").textContent = dirty
    ? tr("未保存")
    : item && id === active
      ? tr("当前使用")
      : "";
  $("current").classList.toggle("draft", dirty);
  $("profiles").replaceChildren();
  $("savedBar").hidden = !profiles.length;
  $("starters").hidden = !!item;

  for (const p of profiles) {
    const btn = el("button", "");
    btn.type = "button";
    btn.className = "entry" + (p.id === id ? " active" : "");
    btn.setAttribute("aria-pressed", String(p.id === id));
    const text = el("span", "");
    text.append(el("strong", p.name), el("small", " · " + p.model));
    btn.append(text);
    if (p.id === active) {
      const dot = el("span", "");
      dot.className = "dot";
      dot.title = tr("当前使用");
      btn.append(dot);
    }
    btn.onclick = () => {
      if (p.id !== id) edit(p);
    };
    $("profiles").append(btn);
  }

  $("remove").hidden = $("test").hidden = !item;
  $("use").hidden = !item || id === active || dirty;
  $("test").disabled = dirty || testing || !!speedId;
  $("test").title = dirty ? tr("请先保存修改") : tr("调用模型，可能计费");

  renderStatus();
  renderStyles();
  renderProject();
  speedUI(current);
  renderStats(current);
}

let initialized = false;
window.addEventListener("message", ({ data: m }) => {
  if (m.type === "discovered") {
    $("discover").disabled = false;
    $("localResult").textContent = m.ports.length
      ? tr("可用模型端口：") + m.ports.join(", ")
      : tr("默认端口未返回模型，可手动填写地址。");
    return;
  }
  if (m.type === "fimDetected" || m.source === "detectFim") {
    if (m.seq !== seq || !probing) return;
    probing = $("saveConnection").disabled = false;
    $("mode").value = m.format ? "fim" : "chat";
    $("fim").value = m.format || "standard";
    if (!dirty) preset = JSON.stringify(data());
    sync();
    hint(m.format ? tr("已验证后文补全，已选择 FIM。") : tr("未验证 FIM，已选择 Chat。可手动切换。"));
    return;
  }
  if (m.type === "connected") {
    $("readyBanner").hidden = false;
    connToggledByUser = true;
    connOpen = false;
    renderStatus();
    return;
  }
  if (m.type === "resetPreview") {
    renderResetPreview(m);
    return;
  }
  if (m.type === "confirmAddress") {
    if (m.seq !== seq) return;
    confirmation = m;
    const save = m.action === "save";
    hint("");
    $("addressDetail").textContent = save
      ? tr("确认信任以下地址？补全会发送光标附近的代码，可能产生费用。\n补全　") +
        m.url +
        tr("\n模型　") +
        m.modelsUrl
      : tr("确认向以下地址请求模型列表？\n") + m.modelsUrl;
    $("approveAddress").textContent = save
      ? tr("确认保存并启用")
      : tr("确认刷新");
    $("connectionActions").hidden = true;
    $("addressCheck").hidden = false;
    $("approveAddress").focus();
    return;
  }
  if (m.type === "speedResult") {
    if (!speedId || m.id !== speedId) return;
    const box = $("speedReport");
    if (m.done != null) {
      box.textContent = tr("测速中 · ") + m.done + " / 3";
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
    if (effects && m.type === "tested" && m.testedId === id && !dirty)
      $("test").classList.add?.("passed");
    render();
  }
  if (m.type === "init" || m.type === "update") {
    effects = !!m.effects;
    document.body?.classList?.toggle("motion", effects && !!m.motion);
    if (!effects) $("test").classList.toggle("passed", false);
    $("host").hidden = !m.host;
    $("host").textContent = m.host || "";
    paused = Boolean(m.paused);
    lastFailure = m.failure || "";
    currentOverrides = Array.isArray(m.overrides) ? m.overrides : [];
    if (m.project) currentProject = m.project;
    if (m.conflicts) renderConflicts(m.conflicts);
    if (m.prefs) {
      if (m.type === "init") dirtyAdvanced.clear();
      syncPrefsToForm(m.prefs);
    }
    profiles = m.profiles || [];
    active = m.active;
    if (m.type === "init") {
      if (!initialized) {
        initialized = true;
        defaultPrompt = m.defaultPrompt || "";
      }
      edit(profiles.find((p) => p.id === active) || profiles[0]);
    } else {
      render();
    }
  } else if (m.type === "modelsTrusted" && m.seq === seq) {
    trustedTarget = target();
  } else if (m.type === "modelsDone" && m.seq === seq) {
    $("fetch").disabled = false;
    hint("");
  } else if (m.type === "models" && m.seq === seq) {
    ids = m.ids;
    $("modelChoices").replaceChildren(
      ...ids.slice(0, 500).map((value) => new Option(value, value)),
    );
    $("fetch").disabled = false;
    hint("");
    $("modelCount").textContent = "（" + ids.length + "）";
    if ($("protocol").value === "ollama" && !ids.length)
      hint(localHelp(), true);
    if (
      autoFim &&
      !id &&
      !$("model").value &&
      ids.length === 1
    ) {
      $("model").value = ids[0];
      detectLocalFim();
    }
    if (document.activeElement === $("model")) show();
  } else if (m.type === "error" && m.source === "models") {
    if (m.seq !== seq) return;
    $("fetch").disabled = false;
    hint(
      m.text +
        ($("protocol").value === "ollama"
          ? " " + localHelp()
          : tr("，可手填 ID")),
      true,
    );
  } else if (m.type === "notice" || m.type === "error") {
    if (m.type === "error" && m.source === "prefs") {
      syncPrefsToForm(currentPrefs);
      renderStyles();
    }
    notice(
      m.text +
        (m.source === "test" && $("protocol").value === "ollama"
          ? " " + localHelp()
          : ""),
      m.type === "error",
    );
  }
});

new MutationObserver(() => render()).observe(document.body, {
  attributes: true,
  attributeFilter: ["class", "style", "data-vscode-theme-id"],
});

if (typeof matchMedia === "function") {
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  motion.addEventListener("change", () =>
    post("systemMotion", motion.matches),
  );
  post("systemMotion", motion.matches);
}
post("ready");
