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
2. 按 `F1`，运行 **Tabloom: 供应商与模型**。选择预设，或填写协议和地址。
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

- **视觉反馈**　`tabloom.visualEffects` 默认开启。请求等待 150 ms 后显示加载图标，接受后短暂标出插入位置。下一处编辑的自动预览在 15 秒后过期。将 `workbench.reduceMotion` 设为 `on` 可停用动画。
- **流式补全**　建议随响应更新。生成中按 `Tab` 接受已显示的内容并停止请求，继续输入会取消旧请求。
- **低延迟补全**　可指定快速模型处理日常单行补全，手动触发和注释生成代码使用主模型。面板分别统计 FIM 和 Chat 的首字及总耗时。
- **代码上下文**　可启用跨文件上下文、项目风格识别和按语言学习补全长度。注释内默认只续写文本，换行生成代码可独立开关。
- **下一处编辑**　按快捷键预测，Tab 跳转，再按 Tab 应用，Esc 取消。悬停查看完整建议。最多修改连续 12 行，原文变化即取消。需要支持指令的模型和端点。
- **排查自动触发**　打开「输出」并选择「Tabloom · 补全触发」，查看跳过请求的原因。

DeepSeek 官方 FIM 可从 `deepseek-flash` 开始，本地可在 Ollama 选择已安装的代码模型。原生 FIM 每次只请求一个候选。注释生成与下一处编辑使用独立的 `tabloom.commentTokens` 预算，默认 512。

面板按连接在本地统计本次会话。就绪耗时从输入到交给编辑器，含等待时间，未计屏幕绘制。采纳率以交给编辑器的建议批次为分母。按需请求不含预取、测速和下一处编辑，不能用于结算。

## English

Tabloom provides inline code completion and next-edit suggestions in VS Code using your own API endpoint or a local Ollama model.

### Quick start

1. Search for `xieshzai233.tabloom` in Extensions or install the VSIX from Releases.
2. Press `F1` and search for **Tabloom: Dashboard**. Pick a preset or enter the protocol and base URL.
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

- **Visual feedback** is enabled by default with `tabloom.visualEffects`. A loading icon appears after 150 ms. Accepted text is briefly highlighted. Automatic next-edit previews expire after 15 seconds. Set `workbench.reduceMotion` to `on` to disable animations.
- **Streaming** updates the suggestion as tokens arrive. Press `Tab` during generation to accept the current text and stop the request. Typing cancels the previous request.
- **Low-latency mode** can route automatic single-line suggestions to a faster model. Manual requests and comment-to-code use the main model. Compare time to first token and total latency for FIM and Chat in the dashboard.
- **Context** can include related files and project style. Tabloom can learn preferred suggestion lengths per language. Comment text and code generation on the next line have separate switches.
- **Next edit** previews up to 12 contiguous lines. Hover for the full suggestion. Tab jumps, Tab again applies, and Esc dismisses. Changes invalidate the preview. This requires an instruction-capable endpoint.
- **Troubleshooting** shows why automatic requests were skipped in the **Tabloom · Completion triggers** output channel.

Try `deepseek-flash` for official DeepSeek FIM or an installed coding model for local Ollama. Native FIM requests one candidate. Comment-to-code and next edits use `tabloom.commentTokens` (default 512).

Session counters stay local to each connection. Time to ready includes debounce and ends at handoff to the editor, before rendering. Acceptance uses suggestion batches returned to the editor. On-demand counts exclude prefetch, benchmarks and next edits. They do not measure billing.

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
