# Tabloom

用自己的 API 或本地 Ollama，在 VS Code 里补全代码。按 `Tab` 接受当前建议。

Use your own API or local Ollama for inline completion in VS Code. Press `Tab` to accept what you see.

![计算已支付订单总额 / Sum paid orders](.github/demos/tabloom-comment.gif)

[中文](#中文) · [English](#english) · [功能演示 / Demos](#功能演示--demos) · [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=xieshzai233.tabloom) · [GitHub Releases](https://github.com/xiezai-777/Tabloom/releases)

首图实录使用本机转发至 DeepSeek 官方 FIM，已剪短等待时间。多行编辑与面板演示使用模拟响应。

The first clip uses the official DeepSeek FIM API via a local relay, with wait time shortened. The next-edit and dashboard examples below use simulated responses.

## 中文

Tabloom 是一款 VS Code 行内代码补全扩展。使用自己的 API 或本机 Ollama，支持单行、多行补全和下一处编辑预测。

### 快速开始

1. 在扩展页搜索 `xieshzai233.tabloom` 并安装，或从 Releases 下载 VSIX 安装。
2. 按 `F1`，运行 **Tabloom: 供应商与模型**。选择**极速补全**（单行 FIM）、**智能补全**（多行 Chat）或**本地补全**（Ollama）。核对参数后点击**使用此配置**，也可手动配置。
3. 输入 Key，刷新模型列表或手填模型 ID。本机 Ollama 默认使用 `http://127.0.0.1:11434`，无需 Key。
4. 点击**保存并启用**。首次使用新地址时，在面板内核对请求地址。打开代码文件，停下输入后按 `Tab` 接受建议。

### 选择补全模式

| 模式 | 适用场景 | 配置 |
| --- | --- | --- |
| FIM | 在光标前后已有代码之间补写，直接发送前缀和后缀 | 新建兼容连接默认使用 FIM。内置 DeepSeek FIM、Codestral、硅基流动 Qwen-Coder 预设 |
| Chat | 通用模型、跨文件引用、项目风格和自定义提示词 | 支持 OpenAI Responses、Chat Completions、Anthropic Messages 和 Ollama |

使用 DeepSeek 官方 FIM 时，基础地址填 `https://api.deepseek.com` 即可。普通补全使用 `/beta/completions`，注释换行生成代码和下一处编辑使用 `/v1/chat/completions`。

如果 FIM 返回 400 或 404，确认模型和端点都支持 FIM。仅支持聊天的服务请切换到 Chat 并填写对应地址。

### 常用功能

- **视觉反馈**　`tabloom.visualEffects` 默认开启。请求等待 150 ms 后显示加载图标，接受后短暂标出插入位置。下一处编辑的自动预览在 15 秒后过期。将 `workbench.reduceMotion` 设为 `on` 可停用动画，`auto` 在能读取系统偏好时跟随系统。
- **流式补全**　建议随响应更新。生成中按 `Tab` 接受已显示的内容并停止请求，继续输入会取消旧请求。
- **低延迟补全**　可指定快速模型处理日常单行补全，手动触发和注释生成代码使用主模型。面板分别统计 FIM 和 Chat 的首字及总耗时。
- **FIM 项目符号**　`tabloom.symbolContext` 默认关闭，独立于跨文件片段。读取同一工作区文件夹中相关的本地源文件（包括未打开的文件），将公开或可见的声明签名发送给当前 FIM 模型。仅限受信任的本地 Java、TS、JS 项目。首次预热未完成时沿用原补全，启用后普通 FIM 暂停预取。
- **项目授权**　在设置面板点「管理项目授权」，或运行「Tabloom: 管理 FIM 项目符号授权」。可为每个工作区文件夹单独开启、关闭或跟随全局设置。选择仅保存在 VS Code 当前工作区的本地状态里，不会写入项目文件。自动提示只检查当前文件，在成功使用普通 FIM 三次且有相关导入时出现。稍后提醒或关闭通知会暂停 7 天。「不再提示」对所有项目生效，仍可手动开启。
- **导入解析**　支持 JSX、TSX、相对导入和本地 index。授权后可使用已安装的语言服务定位 `@/`、`~/` 别名和部分再导出。找不到唯一的工作区内声明时跳过。语言服务的悬停文本不会发送给模型。
- **代码上下文**　可启用跨文件上下文、项目风格识别和按语言学习补全长度。注释内默认只续写文本，换行生成代码可独立开关。
- **下一处编辑**　按快捷键预测，Tab 跳转，再按 Tab 应用，Esc 取消。悬停查看完整建议。最多修改连续 12 行，原文变化即取消。预览时暂停行内补全。自动预览期间，在行首空白处按 Tab 仍可缩进，点击状态栏可跳转。开启 `tabloom.autoNext` 后，每次应用会再请求一次预测，可能计费，每处都需单独确认。需要支持指令的模型和端点。
- **排查自动触发**　打开「输出」并选择「Tabloom · 补全触发」，查看跳过请求的原因。

DeepSeek 官方 FIM 可从 `deepseek-flash` 开始，本地可在 Ollama 选择已安装的代码模型。原生 FIM 每次只请求一个候选。注释生成与下一处编辑使用独立的 `tabloom.commentTokens` 预算，默认 512。

面板按连接在本地统计本次会话。就绪耗时从输入到交给编辑器，含等待时间，未计屏幕绘制。采纳率以交给编辑器的建议批次为分母。按需请求不含预取、测速和下一处编辑，不能用于结算。

注释生成默认严格限制为 16 行，长函数可能截断。可以提高 `tabloom.commentLines` 或开启 `tabloom.finishBlock`，允许额外读取最多 4 行来保留模型给出的闭合行。Python 只在检测到退格到外层缩进或函数体顶层的结束语句时扩展。不会补造括号，也不会突破 Token 和超时限制。

会话 P50/P95 只取最近 100 个有效样本，采纳计数覆盖整个会话。可在补全偏好中开启 `tabloom.usageHistory`（默认关闭）。按本机日期、连接、实际模型和场景保留最近七天的计数、字符数与 10 ms 耗时分布。连接与模型标识仅存摘要，不保存源码、路径、地址、提示词或密钥。跨天合并分布并按总次数计算采纳率。删除连接时删除对应历史，关闭并保存或点击「立即清空历史」可清除全部历史。

## English

Tabloom provides inline code completion and next-edit suggestions in VS Code using your own API endpoint or a local Ollama model.

### Quick start

1. Search for `xieshzai233.tabloom` in Extensions or install the VSIX from Releases.
2. Press `F1` and search for **Tabloom: Dashboard**. Choose **Fast** (one-line FIM), **Multi-line** (Chat) or **Local** (Ollama), review the settings and click **Apply setup**. Manual setup remains available.
3. Enter your API key, then refresh the model list or type a model ID. Local Ollama defaults to `http://127.0.0.1:11434` and needs no key.
4. Click **Save and enable**. Review new endpoints in the panel. Pause while typing, then press `Tab` to accept a suggestion.

### Choosing a mode

| Mode | Best for | Setup |
| --- | --- | --- |
| FIM | Filling a gap using the code before and after the cursor | Default for compatible new connections. Presets include DeepSeek FIM, Codestral and SiliconFlow Qwen-Coder |
| Chat | General models, cross-file context, project style and custom prompts | OpenAI Responses, Chat Completions, Anthropic Messages and Ollama |

For native DeepSeek FIM, enter `https://api.deepseek.com` as the base URL. Completions use `/beta/completions` while comment-to-code and next edits use `/v1/chat/completions`.

If FIM returns HTTP 400 or 404, check that both the model and the endpoint support FIM. For chat-only services, switch to Chat and use the corresponding base URL.

### Features

- **Visual feedback** is enabled by default with `tabloom.visualEffects`. A loading icon appears after 150 ms. Accepted text is briefly highlighted. Automatic next-edit previews expire after 15 seconds. Set `workbench.reduceMotion` to `on` to disable animations or `auto` to follow the system preference when available.
- **Streaming** updates the suggestion as tokens arrive. Press `Tab` during generation to accept the current text and stop the request. Typing cancels the previous request.
- **Low-latency mode** can route automatic single-line suggestions to a faster model. Manual requests and comment-to-code use the main model. Compare time to first token and total latency for FIM and Chat in the dashboard.
- **FIM project symbols**　`tabloom.symbolContext` is off by default and independent of cross-file excerpts. Read related local source files in the same workspace folder, including unopened files, and send visible declarations to the current FIM model. Trusted local Java, TS and JS only. Cold requests omit hints. FIM prefetch is paused while enabled.
- **Project access** · Choose **Manage project access** in the dashboard or run **Tabloom: Manage FIM Project Symbols**. Each workspace folder can enable, disable or inherit the global setting. Decisions stay in local VS Code workspace state. After three successful ordinary FIM requests, Tabloom may suggest enabling symbols if the active document uses relevant imports. Only the current document is checked before consent. Closing the prompt or choosing **Remind me later** snoozes it for seven days. **Don't ask again** applies globally and leaves manual controls available.
- **Import resolution** · Supports JSX, TSX, relative imports and local index files. After opt-in, installed language services can locate `@/` and `~/` aliases and some re-exports. Ambiguous and out-of-scope definitions are skipped. Hover text is never sent to the model.
- **Context** can include related files and project style. Tabloom can learn preferred suggestion lengths per language. Comment text and code generation on the next line have separate switches.
- **Next edit** previews up to 12 contiguous lines. Hover for the full suggestion. Tab jumps, Tab again applies, and Esc dismisses. Changes invalidate the preview. Previews pause inline completions. During automatic previews, Tab still indents in leading whitespace. Click the status bar to jump. With `tabloom.autoNext` enabled, applying an edit requests another prediction. Charges may apply. Confirm each edit separately. Requires an instruction-capable endpoint.
- **Troubleshooting** shows why automatic requests were skipped in the **Tabloom · Completion triggers** output channel.

Try `deepseek-flash` for official DeepSeek FIM or an installed coding model for local Ollama. Native FIM requests one candidate. Comment-to-code and next edits use `tabloom.commentTokens` (default 512).

Session counters stay local to each connection. Time to ready includes debounce and ends at handoff to the editor, before rendering. Acceptance uses suggestion batches returned to the editor. On-demand counts exclude prefetch, benchmarks and next edits. They do not measure billing.

Comment-to-code has a strict 16-line default. Raise `tabloom.commentLines` or enable `tabloom.finishBlock` to read up to four extra lines for closing braces or a Python block with a dedent or a top-level terminating statement. Token limits and timeouts still apply. Tabloom never invents closing delimiters.

Session percentiles use the latest 100 valid samples. Acceptance counts cover the full session. Optional `tabloom.usageHistory` keeps seven local calendar days of counts, characters and 10 ms latency buckets by hashed connection, hashed model and task. Percentiles pool all buckets and acceptance uses total counts. No source, paths, addresses, prompts or keys are stored in history. Removing a connection clears its history. Disable and save or click **Clear history now** to erase all history.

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

两模型首次单行请求（另计）按 Pro、Flash 顺序分别耗时 9999、473 ms。两次模拟继续输入均在发出请求 60 ms 后取消，未返回候选。未测试缓存命中、Codestral 或本地 Qwen。没有真实用户采纳记录或账单，每千次成本和采纳率未知。

First single-line requests, excluded above, took 9999 ms for Pro and 473 ms for Flash in that order. Both cancellation trials stopped after 60 ms without a suggestion. Cache hits, Codestral and local Qwen were untested. User acceptance and cost are unknown. To repeat the 19 potentially billable requests, set `DEEPSEEK_API_KEY` locally and run `node test/bench-deepseek.cjs` from the source checkout.

## 功能演示 / Demos

### 插入高亮 / Insertion highlight

按 `Tab` 接受灰字建议，蓝色背景会标出新增代码并逐渐淡出。动图截自 1.4.3 演示，高亮段为半速回放。

Press `Tab` to accept the suggestion. A blue highlight briefly marks the inserted code and fades out. From the 1.4.3 demo, with the highlight shown at half speed.

![灰字预览、Tab 接受与高亮淡出 / Preview, accept and fade](.github/demos/tabloom-highlight.gif)

### 下一处编辑 / Next edit

返回值改为分页对象后，同时更新总数和列表。按 Tab 跳转，再按 Tab 应用，Esc 取消。

When results become paginated, update the count and item mapping together. Press Tab to jump and again to apply, or Esc to dismiss.

![分页结果多行修改 / Multi-line edit for paginated results](.github/demos/tabloom-next-edit.gif)

### 连接与延迟 / Connection and latency

使用本地模拟连接查看设置与统计。 · Explore settings and session metrics with a simulated local endpoint.

![英文设置与统计 / Dashboard](.github/demos/tabloom-panel.gif)

## 快捷键 / Shortcuts

| 操作 / Action | Windows · Linux | macOS |
| --- | --- | --- |
| 接受 / Accept | `Tab` | `Tab` |
| 忽略 / Dismiss | `Esc` | `Esc` |
| 接受下一行 / Accept next line | `Ctrl+Alt+→` | `Cmd+Option+→` |
| 手动补全 / Trigger completion | `Ctrl+Alt+Space` | `Cmd+Option+Space` |
| 下一处编辑 / Next edit | `Ctrl+Alt+N` | `Cmd+Option+N` |
| 切换连接 / Switch provider | `Ctrl+Alt+M` | `Cmd+Option+M` |
