# Tabloom 高级文档 / Advanced Documentation

[协议与端点兼容 / Protocols & Endpoints](#protocols--endpoints) · [路由条件与补全风格 / Routing & Completion Styles](#routing--completion-styles) · [自适应调节与保护条件 / Adaptive Strategies & Guardrails](#adaptive-strategies--guardrails) · [缓存与流式刷新 / Caching & Streaming](#caching--streaming) · [语言截断与符号解析 / Language Truncation & Symbol Resolution](#language-truncation--symbol-resolution) · [统计口径与七天历史 / Metrics & 7-Day Local History](#metrics--7-day-local-history)

---

## Local servers

| 服务 / Server | 本机地址 / Loopback base | FIM |
| --- | --- | --- |
| Ollama | `http://127.0.0.1:11434` | `/api/generate` |
| LM Studio | `http://127.0.0.1:1234/v1` | `/v1/completions` |
| llama.cpp | `http://127.0.0.1:8080/v1` | `/infill` |
| vLLM | `http://127.0.0.1:8000/v1` | `/v1/completions` |

「检测本地服务」只读取上表四个端口的模型列表，不扫描局域网。端口可自定义。选择本地预设后，选定模型（包括唯一模型自动选中）可能会加载模型。Tabloom 用相同前文、不同后文验证补全，识别 Qwen Coder 时会尝试专用标记。检测最多等待 15 秒。冷启动或样例不匹配可能导致误判，可手动切换模式和「连接高级选项 → FIM 格式」。带密钥、完整端点或远程服务请手动设置。下一处编辑需要同一服务支持对话生成。

**Detect local servers** only reads model lists on the four loopback ports above. You can edit the port. Choosing a model in a local preset (including a single auto-selected model) may load it. Tabloom checks two different suffixes with the same prefix and tries FIM tokens for recognized Qwen Coder names. The check stops after 15 seconds. Cold starts or unexpected output can cause false negatives. Override the mode and FIM format under advanced connection options if needed. Set these manually for authenticated servers, exact URLs and remote endpoints. Next edits require chat generation on the same server.

## Protocols & Endpoints

### 协议与端点兼容（中文）

Tabloom 支持四类协议：

| 协议 | 默认端点路径 | 模型列表路径 | 说明 |
| --- | --- | --- | --- |
| FIM（OpenAI 兼容） | `/v1/completions`（DeepSeek 官方为 `/beta/completions`） | `/v1/models`（DeepSeek 官方为 `/models`） | 原生前缀/后缀补全，温度固定为 `0`，单次仅请求 1 条候选 |
| OpenAI Chat Completions | `/v1/chat/completions` | `/v1/models` | 通用对话接口，支持跨文件片段、项目风格与自定义系统提示词 |
| OpenAI Responses | `/v1/responses` | `/v1/models` | 默认附带 `store: false`；开启**兼容模式**后省略 `store` |
| Anthropic Messages | `/v1/messages` | `/v1/models` | 默认使用 `x-api-key` 认证与 `anthropic-version: 2023-06-01` |
| Ollama | `/api/generate` | `/api/tags` | 本机默认 `http://127.0.0.1:11434`，无需 API Key，支持原生 FIM 与 NDJSON 流式响应 |

- **DeepSeek 官方路由**：基础地址填 `https://api.deepseek.com`（或 `/beta`）且为官方域名时，普通补全自动走 `/beta/completions`，注释生成代码和下一处编辑自动走 `/v1/chat/completions`，并自动禁用思考模式（`thinking: { type: "disabled" }`）。第三方中转或网关不会因模型名含 `deepseek` 而被改写路由或附加字段。
- **兼容模式与旧网关**：若第三方 Chat 网关不支持 `max_completion_tokens`，可在连接高级选项开启**兼容模式**改用 `max_tokens`。
- **完整地址与 FIM 格式**：连接高级选项可勾选**使用完整地址**跳过路径拼接，或将 FIM 格式切换为 `Chat Completions · prefix / suffix`。
- **安全边界**：面板仅接受 HTTPS 或本机 HTTP（`localhost` / `127.0.0.1` / `[::1]`），拒绝 URL 查询参数与凭据。模型列表端点必须与补全地址同源，新地址在首次发送请求前均需在面板内确认。

### Protocols & Endpoints (English)

Tabloom supports native FIM, OpenAI Chat Completions, OpenAI Responses, Anthropic Messages, and local Ollama (`/api/generate`, `/api/tags`).

- **Official DeepSeek routing**: Only canonical `https://api.deepseek.com` connections route ordinary FIM to `/beta/completions`, model listing to `/models`, and comment-to-code / next-edit tasks to `/v1/chat/completions` with thinking disabled. Third-party gateways are never altered based on model names.
- **Compatibility flags**: Enable **Compatibility** per connection (omits `store` on Responses, uses `max_tokens` on Chat) for older gateways.
- **Exact URLs & FIM wire format**: Use **Use exact URL** to bypass path expansion, or switch FIM format to `Chat Completions · prefix / suffix` where supported.
- **Endpoint safety**: Only HTTPS or loopback HTTP (`localhost`, `127.0.0.1`, `[::1]`) is accepted. Model list requests must share the completion endpoint's origin, and new destinations require explicit inline confirmation before sending keys or code.

---

## Routing & Completion Styles

### 路由条件与补全风格（中文）

首页提供三种补全风格（`tabloom.completionStyle`），切换风格**只修改风格偏好，不批量改写用户的底层参数**：

| 风格 | 默认防抖 | 默认行数上限 | 默认 Token 上限 | 上下文预算（前 / 后） | 符号预算 | 典型行为 |
| --- | ---: | ---: | ---: | --- | ---: | --- |
| 极速（`fast`） | 100 ms | 1 行 | 64 | 1400 / 320 字符 | 600 字符 | 优先短促响应与局部上下文 |
| 智能（`smart`，默认） | 150 ms | 4 行 | 96 | 4000 / 1000 字符 | 1200 字符 | 成员调用收紧至单行，函数/类头停顿适度扩充至 8 行 / 256 tokens |
| 完整（`full`） | 180 ms | 12 行 | 320 | 4000 / 1000 字符 | 1200 字符 | 放宽预算并在语法边界收尾，严格遵守用户显式上限 |

- **优先级顺序**：工作区信任、文件排除、项目授权和连接状态最先判断；允许执行后，**用户显式设置 > 补全风格预设 > 自动调节**。显式设置的 `false` 与合法的 `0`（如 `delay: 0`、`suffix: 0`）均会被保留。
- **连接级快速模型**：在连接高级选项启用「低延迟补全」并配置快速模型（例如 `deepseek-flash`）时，日常自动单行补全走快速模型，手动触发、注释生成代码和下一处编辑保留主模型。
- **恢复智能默认**：点击「恢复智能默认」前会先列出所有将被清除的自定义调优项及作用范围（用户设置）。确认后**保留模型连接、API 密钥、排除规则、项目授权及隐私选择**。

### Routing & Completion Styles (English)

Switching `tabloom.completionStyle` (`fast`, `smart`, `full`) only changes the style preference and never overwrites explicit low-level settings.

- **Precedence**: Workspace trust, exclusions, project authorization, and connection state are always evaluated first. When allowed, **explicit user settings > style preset > automatic adaptation**. Explicit `false` and `0` values are always preserved.
- **Connection fast model**: Enabling low-latency mode with a fast model (such as `deepseek-flash`) routes automatic single-line completions to the fast model while keeping the primary model for manual triggers, comment-to-code, and next-edit suggestions.
- **Restore Smart defaults**: Always previews the exact tuning overrides and scope to be cleared before asking confirmation. Connections, API keys, exclusions, project authorizations, and privacy choices are never removed.

---

## Adaptive Strategies & Guardrails

### 自适应调节与保护条件（中文）

Tabloom 的内置自动调节遵循「先用稳定预设，积累足够本地样本后再小幅调节，单次网络超时不引发抖动」原则；显式设置对应参数（`delay`、`maxLines`、`maxTokens`、`prefix`、`suffix`）即可直接覆盖对应策略：

| 策略 | 行为 | 样本门槛与保护条件 |
| --- | --- | --- |
| 防抖调节 | 结合近期按键间隔与请求取消率微调自动防抖 | 至少 8 个本地样本；严格夹在 `[max(80, base-40), min(450, base+150)]`；手动触发为 0 ms；遵守显式 `tabloom.delay`；忽略超时 |
| 长度调节 | 在「智能」风格下，成员访问（如 `ItemTransfer.`）收紧为 1 行，函数/类头停顿扩充至多行并按语法边界收尾 | 严格遵守显式 `maxLines` / `maxTokens` / `finishBlock`；无法确认闭合时保守截断 |
| 上下文预算 | 当连接近期延迟中位数持续偏高时，先缩减低优先级项目签名预算，再适度收紧远端上下文 | 至少 6 个成功样本；使用中位数抗单次超时毛刺；保留光标附近代码，遵守显式 `prefix`/`suffix` |

### Adaptive Strategies & Guardrails (English)

Built-in adaptation starts from stable presets, waits for enough local samples, ignores single-request timeouts, and always yields to explicit user settings (`delay`, `maxLines`, `maxTokens`, `prefix`, `suffix`):

- **Debounce**: Adjusts automatic wait time using median keystroke interval and cancellation rate (min 8 samples, clamped to `[max(80, base-40), min(450, base+150)]`, 0 ms on manual trigger, yields to explicit `tabloom.delay`).
- **Length**: In `smart` style, tightens member access (e.g. `ItemTransfer.`) to a single line and expands function/class headers up to 8 lines / 256 tokens, always obeying explicit user caps.
- **Context budget**: Uses the median of at least 6 successful latency samples per connection to trim low-priority symbol signatures before outer context, preserving cursor-adjacent code and explicit `prefix`/`suffix`.

---

## Caching & Streaming

### 缓存与流式刷新（中文）

- **LRU 与增量复用**：维护 50 条短期候选缓存（TTL 15 秒，按文档、路由、风格、行数上限与符号版本隔离）。继续沿着灰字输入时直接切片复用剩余部分，不发起新请求。
- **流式节流与原子 Tab 接受**：单行流式中间刷新间隔至少 180 ms，多行流式至少 500 ms（均从上一次显示完成后计时，避免高频 `hide/trigger` 造成多行编辑器上下跳动闪烁），结束时立即刷新最终帧。若用户在 hide/trigger 切换瞬间按 `Tab`，扩展会原子插入当前呈现的快照，避免漏接或错位。
- **依赖失效**：切换连接、暂停、取消信任、撤销项目授权或相关依赖文件变更时，立即中止预热与在途流，丢弃旧候选并阻止迟到响应回填缓存。

### Caching & Streaming (English)

- **LRU & incremental reuse**: Keeps up to 50 recent entries (15s TTL), keyed by document, route, style, line cap, and symbol revision. Typing along the visible suggestion slices the remainder without calling the model.
- **Coalesced streaming & atomic Tab**: Intermediate refreshes wait at least 180 ms for single-line and 500 ms for multi-line suggestions—measured after the previous render completes to prevent `hide/trigger` layout strobing—and flush immediately on completion. Pressing `Tab` during a hide/trigger refresh gap commits the exact displayed snapshot atomically.
- **Invalidation**: Switching profiles, pausing, losing workspace trust, revoking project authorization, or changing dependency declarations immediately cancels in-flight streams and prevents stale cache refills.

---

## Language Truncation & Symbol Resolution

### 语言截断与符号解析（中文）

- **代码块截断**：常规补全在空行处截断；注释生成代码（内置上限 16 行，输出预算保底 512 tokens）和完整/函数头块补全支持保留空行并在确认闭合时收尾。花括号语言追踪字符串与注释外的配对 `{}`；Python 仅在检测到退格到外层缩进或函数体顶层 `return`/`raise`/`pass` 时确认闭合，**绝不伪造闭合括号**。若用户显式限制了 `tabloom.maxLines`，始终严格遵守该上限。
- **FIM 项目符号**：仅适用于受信任的本地 **Java、TypeScript、JavaScript、Python、Go 与 Rust** 项目。
  - **Java / TypeScript / JavaScript**：解析相对导入（TypeScript 的相对 `.js` 引用会依次尝试原文件、`.ts`、`.tsx`）、本地 `index` 以及授权后通过 `vscode.executeDefinitionProvider` 定位的 `@/`、`~/` 别名与部分再导出。
  - **Python / Go / Rust**：优先通过 VS Code 原生 LSP（`vscode.executeDefinitionProvider`、`vscode.executeTypeDefinitionProvider` 与 `vscode.executeDocumentSymbolProvider`）以 4 路有界并发获取**文件位置与行号范围**，无 LSP 时回退至确定性本地路径解析；**绝不读取或发送 Hover / 文档字符串等语言服务器文本**。每个目标文件均需先通过同工作区校验、软链接逃逸检测与敏感路径过滤后，再从本地源码中清洗提取公开/可见声明头（自动剥离函数体、默认值、Go 结构体标签、Rust 属性、字面量与私有成员），并在输出清洗阶段过滤各语言声明注释回声。
  - 始终跳过跨根软链接、虚拟环境与构建/依赖目录（`node_modules`、`vendor`、`target`、`venv`、`__pycache__`、`site-packages`、`dist`、`build` 等）以及敏感路径（`.env*`、私钥、`.git/config`、`settings.json` 等）。
- **独立授权边界**：项目符号（按文件夹持久化在 VS Code 本地 `workspaceState`）与已打开文件跨文件片段（`tabloom.crossFile`）完全独立，开启其一不会自动开启另一项。仓库内 `.vscode/settings.json` 无法替用户开启 `symbolContext`、`crossFile`、`diagnostics`、`autoNext`、`usageHistory` 或清空 `excludedLanguages`。

### Language Truncation & Symbol Resolution (English)

- **Block truncation**: Ordinary completions stop at blank lines; comment-to-code (built-in 16-line limit and ≥512 token budget) and full/header block completions preserve blank lines and close at confirmed syntax boundaries. Brace languages track string/comment-aware `{}` pairs; Python confirms closure only on an outer dedent or a top-level `return`/`raise`/`pass`. Delimiters are never invented, and explicit `tabloom.maxLines` caps are strictly enforced.
- **FIM project symbols**: Available only in trusted local **Java, TypeScript, JavaScript, Python, Go, and Rust** workspace folders.
  - **Java / TypeScript / JavaScript**: Resolves relative imports, local `index` files, and opted-in definition locations for `@/` and `~/` aliases and select re-exports inside the same workspace root.
  - **Python / Go / Rust**: Uses VS Code's built-in LSP (`vscode.executeDefinitionProvider`, `vscode.executeTypeDefinitionProvider`, and `vscode.executeDocumentSymbolProvider`) with bounded 4-way concurrency strictly for **file paths and symbol line ranges**, with deterministic local path fallback when no language server is active. **Hover markdown and provider text are never read or serialized.** Every resolved target must pass workspace-root containment, symlink-escape checks, and exclusion rules before local source headers are sanitized (stripping function bodies, default values, Go struct tags, Rust attributes, literals, and private members), and echoed symbol comment headers are suppressed during output cleaning.
  - Always rejects cross-root symlinks, virtual environments and build/dependency directories (`node_modules`, `vendor`, `target`, `venv`, `__pycache__`, `site-packages`, `dist`, `build`, etc.), and sensitive paths (`.env*`, private keys, `.git/config`, `settings.json`).
- **Independent authorization**: Project symbols (stored per folder in VS Code local `workspaceState`) and open-file cross-file snippets (`tabloom.crossFile`) are managed independently. Checked-in repository settings can never enable `symbolContext`, `crossFile`, `diagnostics`, `autoNext`, `usageHistory`, or strip `excludedLanguages`.

---

## Next-edit modes

| 面板 / Panel | 设置 / Settings | 行为 / Behavior |
| --- | --- | --- |
| 省钱 / Economy | `autoNext=false` | 仅手动预测，保留行内补全。Manual next edits only. Inline completion stays available. |
| 均衡 / Balanced | `autoNext=true`, `nextPolicy=balanced` | 默认。一次替换至少两个字符且新文本至少两个字符，或一次插入至少六个字符且含括号、花括号、等号、冒号或换行时，停顿 1.6 秒后尝试预测。采纳后不追问。One prediction after a qualifying replacement or structural insertion, with no follow-up after acceptance. |
| 连续 / Continuous | `autoNext=true`, `nextPolicy=continuous` | 普通编辑停顿或采纳后继续预测。Predict after ordinary edits or acceptance. |

以上配置使用 `tabloom.` 前缀。普通注释、撤销、重做及不符合条件的编辑仍会被过滤。两个自动模式都可能产生额外请求。省钱模式也会为手动预测、行内补全和测试发送请求。启用自动预测的旧用户升级后默认使用均衡，可选连续恢复之前的行为。

Use the `tabloom.` prefix for each setting. Automatic predictions may incur extra charges. Previously disabled predictions stay off. Existing automatic users start with Balanced.

## Metrics & 7-Day Local History

### 模型请求和费用 / Model requests and cost

- 每次向模型发出请求时按连接累计，包括行内补全、下一处编辑、连接测试、测速和这些操作的重试。模型列表查询不计入。缓存命中包括短期候选和继续输入时复用的剩余文本。百分比为命中次数除以命中次数与行内请求次数之和。行内空响应仅指服务商未返回非空文本。
- 这些计数仅保留在当前扩展会话的内存中，删除连接时清除。请求未完成时可能已产生费用。未完成或无单价的请求不计入金额。有已定价成功请求且同时存在缺失项时，金额标为「部分」。满 10 次有单价的已完成请求后，明细显示每千次估算。
- 输入和输出优先读服务商回报。缺少任一项时，缺少的部分按请求正文或已收到文本的 UTF-8 字节数除以 3 向上取整。提前截断、推理 Token、缓存写入、分时折扣和不同分词规则都会带来误差。
- 2026-12-16 核对的 [DeepSeek 官方高峰单价](https://api-docs.deepseek.com/zh-cn/quick_start/pricing)仅用于官方端点。每百万 Token 依次按输入、输出、缓存输入计费，Flash 为 ¥2 / ¥8 / ¥0.04，V4 Pro 为 ¥9 / ¥27 / ¥0.30。请以服务商账单为准。
- 「设置单价」打开用户设置。按实际路由的模型 ID 填人民币单价，第三项可省略，默认与输入同价。自定义单价覆盖内置单价，同名模型共用设置，修改仅影响后续请求。若本机模型无 API 费用，可填 `[0, 0]`。

```json
{
  "tabloom.prices": {
    "my-model": [2, 8, 0.04],
    "local-model": [0, 0]
  }
}
```

Session counts include model calls for inline completion, next edits, tests, benchmarks and retries. Model listings are excluded. Local hit rate is hits divided by hits plus inline requests. Unpriced and unfinished calls are counted but excluded from cost. Partial totals are marked. Cost per 1,000 priced requests appears after ten priced completions. These counters live in memory, separately from optional history.

Set `tabloom.prices` by exact routed model ID in CNY per million tokens, in the order input, output and optional cached input. Overrides apply to subsequent calls. The official DeepSeek endpoint uses peak Flash and V4 Pro rates by default. Missing token counts are approximated at three UTF-8 bytes per token. Actual bills can differ.

### 统计口径与七天本机历史（中文）

- **就绪耗时**：从停止输入到首批可用建议交给编辑器，包含防抖时间，不含屏幕绘制。
- **采纳率**：以交给编辑器的建议批次为分母；当日或会话有效批次不足 3 次时显示「暂无数据」，延迟在无成功样本时显示「暂无数据」。
- **按需请求**：仅统计行内补全触发的按需请求，不含测速与下一处编辑，不作为计费账单。
- **本机七天统计**：`tabloom.usageHistory` 默认关闭。开启后按本机自然日、连接摘要、模型摘要和场景保存计数、字符数及 10 ms 耗时分桶；不保存源码、路径、地址、提示词或密钥。关闭或删除连接时立即清除对应历史。

### Metrics & 7-Day Local History (English)

- **Time to ready**: Measured from edit pause to first usable editor handoff (includes debounce, excludes painting).
- **Acceptance rate**: Accepted suggestions divided by delivered batches; displays **No data yet** when fewer than 3 batches exist (and **No data yet** for latency when no successful samples exist).
- **On-demand calls**: Excludes benchmarks and next edits; not a billing meter.
- **Local 7-day history**: `tabloom.usageHistory` is off by default. When enabled, stores only anonymous daily aggregates (hashed connection/model IDs, counts, characters, 10 ms latency buckets)—never source code, paths, URLs, prompts, or keys. Disabling or deleting a connection immediately erases stored history.
