# Tabloom

专注纯 `Tab` 体验的 VS Code 代码补全扩展：**零运行时依赖、安全隔离默认保守、自带 API 或本机 Ollama**，开箱即用流式补全与下一处编辑预测。

A focused, pure-`Tab` VS Code code completion extension: **zero runtime dependencies, strict security isolation by default, bring your own API or local Ollama** for streaming inline completions and next-edit predictions.

> **不做大而全的聊天侧边栏** · 只打磨行内补全与下一处编辑 · 纯原生打包无运行时依赖 · 单文件起步、按文件夹显式授权、敏感文件硬排除
>
> **No bloated chat sidebar** · Inline completions & next-edit only · Zero runtime dependencies · Current-file by default, per-folder project opt-in, sensitive paths always excluded

![计算已支付订单总额 / Sum paid orders](.github/demos/tabloom-comment.gif)

[三步开始 / 3-Step Start](#三步开始--3-step-start) · [中文](#中文) · [English](#english) · [实测与搭配 / Benchmarks](#就绪耗时实测--time-to-ready) · [高级文档 / Advanced Docs](https://github.com/xiezai-777/Tabloom/blob/main/docs/advanced.md) · [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=xieshzai233.tabloom) · [GitHub Releases](https://github.com/xiezai-777/Tabloom/releases)

四段演示均在本地 VS Code 中用 Tabloom 直连 DeepSeek 官方 API（deepseek-flash）真实请求录制，未使用模拟响应；GIF 已剪短等待并加快回放。

All four clips were recorded in local VS Code with Tabloom making real requests to the official DeepSeek API (deepseek-flash); no simulated responses were used. Wait time is shortened and playback is sped up.

## 三步开始 / 3-Step Start

1. **安装扩展 / Install**：在 VS Code 扩展页搜索 `xieshzai233.tabloom` 并安装，或从 Releases 安装 VSIX。 / Search `xieshzai233.tabloom` in Extensions or install the VSIX from Releases.
2. **连接模型 / Connect**：按 `F1` 运行 **Tabloom: 打开控制面板**（**Tabloom: Open Control Panel**），选择服务商预设（DeepSeek FIM、Codestral、硅基流动、OpenAI 兼容、Anthropic 或本机 Ollama），按需填入 API Key 后点击**保存并启用**。 / Run **Tabloom: Open Control Panel**, pick a provider preset (DeepSeek FIM, Codestral, SiliconFlow, OpenAI-compatible, Anthropic, or local Ollama), enter your API key if needed, and click **Save and enable**.
3. **开始输入 / Code**：回到编辑器继续写代码，停顿后按 `Tab` 接受灰字建议。 / Return to the editor, start typing, and press `Tab` to accept suggestions.

---

## 中文

### 核心功能

- **首页五项决定**：控制面板聚焦运行状态、供应商配置、补全风格、下一处编辑预测与项目上下文，其余控制折叠在底部「高级设置」。
- **三种补全风格**：默认**智能**模式跟随输入节奏，在成员调用时快速补全，在函数头停顿时适度扩展代码块；也可随时切换为**极速**或**完整**。切换风格不会覆盖你手动设置的底层上限。
- **流式补全与视觉反馈**：建议边生成边刷新，生成中按 `Tab` 原子接受当前可见内容，继续输入立即取消旧请求。支持等待加载提示、插入高亮淡出，并遵循 `workbench.reduceMotion`。
- **下一处编辑预测**：编辑停顿或应用修改后预测关联改动，按 `Tab` 跳转、再按 `Tab` 应用、`Esc` 取消。自动预测会产生额外模型请求，新装默认开启且在开关旁明确标注费用影响，从旧版本升级保留原默认行为，可随时单独关闭。
- **按项目授权的多语言 LSP 上下文**：默认仅使用当前文件。支持按工作区文件夹单独开启或撤销「项目符号」，现已覆盖 **Java、TypeScript、JavaScript、Python、Go 与 Rust**；借助 VS Code 原生 LSP 仅解析定义位置与符号结构（绝不发送 Hover 文本），严守工作区边界并只提取可见声明签名，多根工作区切换文件时面板同步显示当前文件夹授权状态。
- **本机使用统计**：首页只展示今日采纳次数、采纳率（样本不足时显示「暂无数据」）与估算节省输入量；展开可查看耗时趋势、测速与可选的七天匿名本机汇总。

### 隐私与授权说明

- **零运行时依赖与自带连接**：纯 Node 与 VS Code 原生 API 实现，无第三方运行时依赖、无中转服务；代码仅直接发往你在面板确认过的 API 端点或本机 Ollama；API 密钥仅保存在 VS Code `SecretStorage` 中。
- **严格隔离扩展授权**：项目符号与已打开文件片段（跨文件上下文）分开管理，开启其一不会自动开启另一项。仓库内的 `.vscode/settings.json` 无法替用户开启项目符号、跨文件片段、错误诊断、预取、自动下一处编辑或本地历史，也无法取消排除规则。
- **自动跳过敏感文件**：`.env*`、私钥（`.pem`/`.key`/`id_rsa` 等）、`.npmrc`、`.aws/credentials`、`.git/config` 和 `settings.json` 始终自动排除。
- **零源码统计**：本机七天统计默认关闭，开启后仅保存匿名计数与耗时分桶，不记录源码、路径、地址、提示词或密钥。

### 常见问题

- **FIM 返回 400 或 404 怎么办？** 请确认服务商端点与所选模型均支持 FIM；仅支持对话接口的网关可在连接设置中切换为 `Chat` 模式。详见[协议与端点兼容](https://github.com/xiezai-777/Tabloom/blob/main/docs/advanced.md#protocols--endpoints)。
- **老版本升级后会被重置设置吗？** 不会。升级会保留所有显式设置（包括 `false` 和 `0`）、密钥、项目授权、排除规则以及原有的 `autoNext` 行为。点击「恢复智能默认」前会先列出将清除的调优项并请求确认。
- **如何避免与 GitHub Copilot 冲突？** 在面板底部「高级设置 → 补全冲突管理」开启「联动 Copilot」，Tabloom 运行期间会自动暂停 Copilot 行内与下一处编辑建议，暂停 Tabloom 后恢复，聊天不受影响。
- **为什么某个位置没有触发自动补全？** 打开 VS Code「输出」面板选择「Tabloom · 补全触发」即可查看跳过原因，也可随时按 `Ctrl+Alt+Space`（macOS 为 `Cmd+Option+Space`）手动触发。
- **协议兼容、路由规则、缓存与截断细节在哪看？** 请查阅 [高级文档 (docs/advanced.md)](https://github.com/xiezai-777/Tabloom/blob/main/docs/advanced.md)。

---

## English

### Core features

- **Five home decisions**: The Control Panel keeps runtime status, model connection, completion style, next-edit prediction, and project context front and center, with fine-grained controls tucked under **Advanced settings**.
- **Three completion styles**: **Smart** (default) follows your typing rhythm—staying concise on member access and expanding thoughtfully at function headers—while **Fast** and **Full** are one click away. Switching styles never overwrites your explicit low-level limits.
- **Streaming & visual feedback**: Suggestions update as tokens arrive. Press `Tab` mid-stream to atomically accept what is displayed; keep typing to cancel stale requests. Respects `workbench.reduceMotion`.
- **Next-edit prediction**: Previews related multi-line edits—`Tab` jumps, `Tab` applies, `Esc` dismisses. Because automatic predictions make extra model calls, the toggle clearly discloses cost impact; fresh installs start enabled while upgrades preserve your prior behavior, and it can be disabled without affecting regular completions.
- **Per-folder multi-language LSP project context**: Starts with the current file only. Opt into Project Symbols per workspace folder for **Java, TypeScript, JavaScript, Python, Go, and Rust**. Uses VS Code's built-in LSP strictly for definition locations and symbol structure (hover text is never sent), verifies workspace boundaries before reading local files, and sends visible declaration signatures only. Multi-root workspaces sync the active folder's authorization live in the panel.
- **Local usage stats**: Displays today's accepted count, acceptance rate (**No data yet** until enough samples arrive), and estimated saved typing; expand for latency charts, benchmarks, and optional 7-day anonymous local history.

### Privacy & authorization

- **Zero runtime dependencies & bring your own endpoint**: Built purely on Node.js and VS Code APIs with zero runtime dependencies and no proxy server. Code goes straight to the endpoint you approve or local Ollama, and API keys stay inside VS Code `SecretStorage`.
- **Strict opt-in isolation**: Project Symbols and open-file cross-file snippets are managed separately—enabling one never enables the other. Checked-in `.vscode/settings.json` files can never opt you into project symbols, cross-file snippets, diagnostics, prefetch, automatic next edits, or usage history, nor remove exclusions.
- **Automatic sensitive-path exclusions**: `.env*`, private keys (`.pem`, `.key`, `id_rsa`, etc.), `.npmrc`, `.aws/credentials`, `.git/config`, and `settings.json` are always skipped before reading.
- **No source in history**: Local 7-day history is off by default and stores only anonymous counts and latency buckets—never source code, paths, URLs, prompts, or keys.

### FAQ

- **FIM returns HTTP 400 or 404?** Make sure both the endpoint and selected model support FIM; for chat-only gateways, switch the connection mode to `Chat`. See [Protocols & Endpoints](https://github.com/xiezai-777/Tabloom/blob/main/docs/advanced.md#protocols--endpoints).
- **Will upgrading overwrite my v1.6.x settings?** No. Upgrades preserve all explicit settings (including `false` and `0`), keys, project grants, exclusions, and prior `autoNext` behavior. **Restore Smart defaults** previews every tuning key to clear before confirming.
- **Using Tabloom alongside GitHub Copilot?** Enable **Link Copilot** in **Advanced settings** to pause Copilot inline and next-edit suggestions while Tabloom is active and restore them when paused (Copilot Chat stays enabled).
- **Why didn't automatic completion trigger?** Check the **Tabloom · Completion triggers** Output channel for skip reasons, or press `Ctrl+Alt+Space` (`Cmd+Option+Space` on macOS) to trigger manually.
- **Where are protocol, routing, caching, and language truncation details?** See [Advanced Documentation (docs/advanced.md)](https://github.com/xiezai-777/Tabloom/blob/main/docs/advanced.md).

---

## 就绪耗时实测 / Time to ready

2026-12-15（UTC+8）· Linux x64 · Node.js 24.24.0 · 云端测试环境经代理访问 DeepSeek 官方 API。使用固定 JavaScript 样本、120 ms 延迟、流式输出，绕过扩展缓存。计时截止首批有效候选交给模拟编辑器，不含绘制。每组仅 3 次，P95 是该组最大值。

Fixed JavaScript inputs via a cloud proxy, 120 ms debounce, streaming, no extension cache. Times end at the first usable handoff to a simulated editor. With three warm samples per row, P95 is the maximum.

| 模型 / Model | 场景 / Task | Token 上限 | n | P50 / P95 (ms) |
| --- | --- | ---: | ---: | ---: |
| deepseek-flash · FIM | 单行 / Single line | 96 | 3 | 499 / 643 |
| deepseek-v4-pro · FIM | 单行 / Single line | 96 | 3 | 6779 / 6955 |
| deepseek-flash · FIM | 函数中间 / Infill | 96 | 3 | 591 / 5840 |
| deepseek-v4-pro · FIM | 函数中间 / Infill | 96 | 3 | 1078 / 5926 |
| deepseek-v4-pro · Chat | 注释生成 / Comment to code | 512 | 3 | 1405 / 6298 |

**建议搭配**：日常自动补全把快速模型设为 `deepseek-flash`（或本机 Ollama 轻量代码模型），将 `deepseek-v4-pro` 这类大模型留给手动触发、注释生成和下一处编辑。表中函数中间与大模型的偶发高延迟主要来自上游推理波动，而非插件本身开销。

**Recommended setup**: Use `deepseek-flash` (or a small local Ollama coding model) as the fast model for automatic completions, and keep larger models like `deepseek-v4-pro` for manual triggers, comment-to-code, and next-edit suggestions. High P95 spikes above come from upstream inference variance rather than extension overhead.

两模型首次单行请求（另计）按 Pro、Flash 顺序分别耗时 9999、473 ms。两次模拟继续输入均在发出请求 60 ms 后取消，未返回候选。未测试缓存命中、Codestral 或本地 Qwen。没有真实用户采纳记录或账单，每千次成本和采纳率未知。

First single-line requests, excluded above, took 9999 ms for Pro and 473 ms for Flash in that order. Both cancellation trials stopped after 60 ms without a suggestion. Cache hits, Codestral and local Qwen were untested. User acceptance and cost are unknown. To repeat the 19 potentially billable requests, set `DEEPSEEK_API_KEY` locally and run `node test/bench-deepseek.cjs` from the source checkout.

---

## 功能演示 / Demos

### 插入高亮 / Insertion highlight

按 `Tab` 接受灰字建议，蓝色背景会标出新增代码并逐渐淡出。

Press `Tab` to accept the suggestion. A blue highlight briefly marks the inserted code and fades out.

![灰字预览、Tab 接受与高亮淡出 / Preview, accept and fade](.github/demos/tabloom-highlight.gif)

### 下一处编辑 / Next edit

把函数名 `listOrders` 改为 `fetchOrders` 后，下一处编辑依次更新两处调用。按 Ctrl+Alt+N 预测，Tab 跳转，再按 Tab 应用，Esc 取消。

After renaming `listOrders` to `fetchOrders`, next edit updates both call sites in turn. Press Ctrl+Alt+N to predict, Tab to jump, and Tab again to apply; Esc dismisses.

![重命名后更新两处调用 / Renaming updates both call sites](.github/demos/tabloom-next-edit.gif)

### 控制面板与统计 / Control panel and stats

![控制面板与统计 / Control panel](.github/demos/tabloom-panel.gif)

---

## 快捷键 / Shortcuts

| 操作 / Action | Windows · Linux | macOS |
| --- | --- | --- |
| 接受 / Accept | `Tab` | `Tab` |
| 忽略 / Dismiss | `Esc` | `Esc` |
| 接受下一行 / Accept next line | `Ctrl+Alt+→` | `Cmd+Option+→` |
| 手动补全 / Trigger completion | `Ctrl+Alt+Space` | `Cmd+Option+Space` |
| 下一处编辑 / Next edit | `Ctrl+Alt+N` | `Cmd+Option+N` |
| 切换连接 / Switch provider | `Ctrl+Alt+M` | `Cmd+Option+M` |
