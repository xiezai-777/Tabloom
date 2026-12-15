"use strict";
// Completion styles, project context authorization, advanced settings and reset preview.

const SETTING_LABELS = {
  completionStyle: tr("补全风格"),
  delay: tr("触发延迟 (ms)"),
  maxLines: tr("补全行数上限"),
  maxTokens: tr("输出 Token 上限"),
  prefix: tr("光标前字符数"),
  suffix: tr("光标后字符数"),
  finishBlock: tr("语法边界收尾"),
  smartTrigger: tr("智能触发"),
  timeout: tr("请求超时 (秒)"),
  stream: tr("流式接收"),
  legacyTokens: tr("兼容旧 Chat 网关"),
  adaptive: tr("按语言自适应学习"),
  adaptiveControls: tr("自适应策略开关"),
  incremental: tr("增量补全"),
  style: tr("识别项目风格"),
  completeComments: tr("补全注释文本"),
  commentCode: tr("注释生成代码"),
  prefetch: tr("智能预取"),
  candidates: tr("手动候选数"),
  commentLines: tr("注释生成行数"),
  commentTokens: tr("注释与编辑 Token 上限"),
  systemPrompt: tr("系统提示词"),
  "connection.fast": tr("连接低延迟模式"),
};

const ADVANCED_FIELDS = [
  "maxLines",
  "maxTokens",
  "finishBlock",
  "delay",
  "timeout",
  "prefetch",
  "candidates",
  "excludedLanguages",
  "crossFile",
  "symbolContext",
  "diagnostics",
  "style",
  "completeComments",
  "commentCode",
  "systemPrompt",
  "auto",
  "stream",
  "legacyTokens",
  "visualEffects",
  "adaptive",
];

function counter() {
  $("counter").textContent = ($("systemPrompt").value || "").length + " / 4000";
}

function costs() {
  $("extra").hidden = Number($("candidates").value) <= 1;
}

function renderStyles() {
  const activeStyle = currentPrefs.completionStyle || "smart";
  const map = {
    fast: "styleFast",
    smart: "styleSmart",
    full: "styleFull",
  };
  for (const [style, btnId] of Object.entries(map)) {
    $(btnId).setAttribute("aria-checked", String(style === activeStyle));
  }
  const hasOverrides = currentOverrides.length > 0;
  $("customBanner").hidden = !hasOverrides;
  if (hasOverrides) {
    const names = currentOverrides.map(
      (o) => SETTING_LABELS[o.key] || o.key,
    );
    $("customSummary").textContent =
      tr("部分参数已自定义") + "：" + names.join("、");
  }
  const overrideSet = new Set(currentOverrides.map((o) => o.key));
  for (const label of document.querySelectorAll("[data-key]")) {
    const customized = overrideSet.has(label.dataset.key);
    label.classList.toggle("customized", customized);
    const tag = label.querySelector?.(".customTag");
    if (tag) tag.hidden = !customized;
  }
}

function describeSource(folder) {
  if (!folder) return tr("未开启");
  if (folder.source === "project") return tr("已开启 · 仅此项目授权");
  if (folder.source === "global") return tr("已开启 · 来自全局授权");
  if (folder.source === "project-denied") return tr("已关闭 · 仅此项目已撤销");
  return tr("未开启（仅使用当前文件）");
}

function renderProject() {
  const { trusted, activeFolder, folders = [] } = currentProject || {};
  if (!trusted) {
    $("projectFolderName").textContent = tr("工作区未受信任");
    $("projectAuthSource").textContent = tr("已关闭（受限模式）");
    $("projectActions").hidden = true;
    $("projectFolders").hidden = true;
    return;
  }
  if (!activeFolder) {
    $("projectFolderName").textContent = tr("未打开本地项目");
    $("projectAuthSource").textContent = tr("未开启（仅使用当前文件）");
    $("projectActions").hidden = true;
  } else {
    $("projectFolderName").textContent = activeFolder.name;
    $("projectAuthSource").textContent = describeSource(activeFolder);
    $("projectActions").hidden = false;
    $("projectEnable").hidden = Boolean(activeFolder.effective);
    $("projectRevoke").hidden = !activeFolder.effective;
    $("projectInherit").hidden = typeof activeFolder.decision !== "boolean";
  }

  const list = $("projectFolders");
  list.replaceChildren();
  list.hidden = folders.length <= 1;
  if (folders.length > 1) {
    for (const f of folders) {
      const row = el("div", "");
      row.className =
        "folderRow" +
        (activeFolder && activeFolder.id === f.id ? " current" : "");
      const info = el("div", "");
      info.append(
        el("strong", f.name),
        el("small", " · " + describeSource(f)),
      );
      const btn = el(
        "button",
        f.effective ? tr("撤销授权") : tr("为此项目开启"),
      );
      btn.type = "button";
      btn.onclick = () =>
        post("setProjectAccess", {
          folderId: f.id,
          value: !f.effective,
        });
      row.append(info, btn);
      list.append(row);
    }
  }
}

function renderConflicts({ linked, found, status, others }) {
  $("copilotLink").checked = linked;
  $("copilotLink").disabled = !found && !linked;
  $("copilotStatus").textContent = status;
  $("otherProviders").hidden = !others.length;
  $("otherProviders").textContent = tr("其他补全扩展：") + others.join("、");
}

function syncPrefsToForm(prefs) {
  currentPrefs = prefs || {};
  $("autoNext").checked = Boolean(prefs.autoNext);
  $("usageHistory").checked = Boolean(prefs.usageHistory);
  for (const fieldId of ADVANCED_FIELDS) {
    if (dirtyAdvanced.has(fieldId)) continue;
    const f = $(fieldId);
    if (!f) continue;
    if (fieldId === "excludedLanguages") {
      f.value = Array.isArray(prefs[fieldId]) ? prefs[fieldId].join(", ") : "";
    } else if (f.type === "checkbox") {
      f.checked = Boolean(prefs[fieldId]);
    } else {
      f.value = prefs[fieldId] ?? "";
    }
  }
  counter();
  costs();
}

function renderResetPreview(m) {
  const items = m.preview?.items || [];
  if (!items.length) {
    $("resetPreviewBox").hidden = true;
    notice(tr("当前已是智能默认设置"));
    return;
  }
  resetToken = m.token || "";
  $("resetPreviewIntro").textContent =
    tr("以下 ") +
    items.length +
    tr(" 项自定义调优设置将从「用户设置」中清除并恢复为智能默认：");
  $("resetPreviewList").replaceChildren(
    ...items.map((item) =>
      el(
        "li",
        (SETTING_LABELS[item.key] || item.key) +
          " = " +
          JSON.stringify(item.value) +
          " · " +
          tr("用户设置"),
      ),
    ),
  );
  $("resetPreviewBox").hidden = false;
}

$("systemPrompt").oninput = () => {
  dirtyAdvanced.add("systemPrompt");
  counter();
};
$("restore").onclick = () => {
  $("systemPrompt").value = "";
  dirtyAdvanced.add("systemPrompt");
  counter();
};
$("example").onclick = () => {
  $("systemPrompt").value = tr(
    "使用项目已有的 Java 版本和 API。优先复用当前类中的字段、方法和常量。避免引入新依赖，不确定时不要猜测方法名。必要的注释使用简体中文。",
  );
  dirtyAdvanced.add("systemPrompt");
  counter();
};

for (const [btnId, style] of [
  ["styleFast", "fast"],
  ["styleSmart", "smart"],
  ["styleFull", "full"],
]) {
  $(btnId).onclick = () => {
    currentPrefs = { ...currentPrefs, completionStyle: style };
    renderStyles();
    post("prefs", { completionStyle: style });
  };
}

$("viewCustom").onclick = () => {
  $("advancedSection").open = true;
  $("advancedSection").scrollIntoView?.({ behavior: "smooth" });
};
$("openReset").onclick = () => {
  $("advancedSection").open = true;
  post("resetPreview");
};

$("autoNext").onchange = () => {
  post("prefs", { autoNext: $("autoNext").checked });
};
$("usageHistory").onchange = () => {
  post("prefs", { usageHistory: $("usageHistory").checked });
};
$("clearHistory").onclick = () => post("clearHistory");

$("projectSymbols").onclick = () => post("projectSymbols");
$("projectEnable").onclick = () => {
  if (currentProject?.activeFolder)
    post("setProjectAccess", {
      folderId: currentProject.activeFolder.id,
      value: true,
    });
};
$("projectRevoke").onclick = () => {
  if (currentProject?.activeFolder)
    post("setProjectAccess", {
      folderId: currentProject.activeFolder.id,
      value: false,
    });
};
$("projectInherit").onclick = () => {
  if (currentProject?.activeFolder)
    post("setProjectAccess", {
      folderId: currentProject.activeFolder.id,
      value: undefined,
    });
};

for (const fieldId of ADVANCED_FIELDS) {
  const f = $(fieldId);
  if (!f) continue;
  const mark = () => {
    dirtyAdvanced.add(fieldId);
    if (fieldId === "candidates") costs();
  };
  f.onchange = mark;
  if (f.type !== "checkbox" && f.tagName !== "SELECT") {
    const prev = f.oninput;
    f.oninput = (ev) => {
      mark();
      prev?.(ev);
    };
  }
}

$("advancedForm").onsubmit = (e) => {
  e.preventDefault();
  if (!dirtyAdvanced.size) {
    notice(tr("没有未保存的高级修改"));
    return;
  }
  const payload = {};
  for (const fieldId of dirtyAdvanced) {
    const f = $(fieldId);
    if (!f) continue;
    if (fieldId === "excludedLanguages") {
      payload[fieldId] = (f.value || "")
        .split(/[\s,，]+/)
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (f.type === "checkbox") {
      payload[fieldId] = f.checked;
    } else if (f.type === "number" || fieldId === "candidates") {
      payload[fieldId] = Number(f.value);
    } else {
      payload[fieldId] = f.value;
    }
  }
  dirtyAdvanced.clear();
  post("prefs", payload);
};

$("resetDefaultsBtn").onclick = () => post("resetPreview");
$("cancelReset").onclick = () => {
  resetToken = "";
  $("resetPreviewBox").hidden = true;
};
$("confirmReset").onclick = () => {
  if (!resetToken) return;
  const token = resetToken;
  resetToken = "";
  $("resetPreviewBox").hidden = true;
  post("resetDefaults", undefined, { token });
};
$("forget").onclick = () => post("forget");
$("openSettings").onclick = () => post("openSettings");
$("inspectStyle").onclick = () => post("inspectStyle");
$("copilotLink").onchange = () => {
  $("copilotLink").disabled = true;
  post("copilotLink", $("copilotLink").checked);
};
