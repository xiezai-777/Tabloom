# Tabloom 高级文档 / Advanced Documentation

[协议与端点兼容 / Protocols & Endpoints](#protocols--endpoints) · [路由条件与补全风格 / Routing & Completion Styles](#routing--completion-styles) · [自适应调节与保护条件 / Adaptive Strategies & Guardrails](#adaptive-strategies--guardrails) · [缓存、预取与流式刷新 / Caching, Prefetch & Streaming](#caching-prefetch--streaming) · [语言截断与符号解析 / Language Truncation & Symbol Resolution](#language-truncation--symbol-resolution) · [统计口径与七天历史 / Metrics & 7-Day Local History](#metrics--7-day-local-history)

---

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
- **兼容模式与旧网关**：若第三方 Chat 网关不支持 `max_completion_tokens`，可在连接高级选项开启**兼容模式**，或在高级设置开启 `tabloom.legacyTokens` 改用 `max_tokens`。
- **完整地址与 FIM 格式**：连接高级选项可勾选**使用完整地址**跳过路径拼接，或将 FIM 格式切换为 `Chat Completions · prefix / suffix`。
- **安全边界**：面板仅接受 HTTPS 或本机 HTTP（`localhost` / `127.0.0.1` / `[::1]`），拒绝 URL 查询参数与凭据。模型列表端点必须与补全地址同源，新地址在首次发送请求前均需在面板内确认。

### Protocols & Endpoints (English)

Tabloom supports native FIM, OpenAI Chat Completions, OpenAI Responses, Anthropic Messages, and local Ollama (`/api/generate`, `/api/tags`).

- **Official DeepSeek routing**: Only canonical `https://api.deepseek.com` connections route ordinary FIM to `/beta/completions`, model listing to `/models`, and comment-to-code / next-edit tasks to `/v1/chat/completions` with thinking disabled. Third-party gateways are never altered based on model names.
- **Compatibility flags**: Enable **Compatibility** per connection (omits `store` on Responses, uses `max_tokens` on Chat) or `tabloom.legacyTokens` globally for older Chat gateways.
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

Tabloom 的自动调节遵循「先用稳定预设，积累足够本地样本后再小幅调节，单次网络超时不引发抖动」原则。可通过 `tabloom.adaptiveControls` 独立开关每项策略：

| 策略键 | 行为 | 样本门槛与保护条件 |
| --- | --- | --- |
| `debounce` | 结合近期按键间隔与请求取消率微调自动防抖 | 至少 8 个本地样本；严格夹在 `[max(80, base-40), min(450, base+150)]`；手动触发为 0 ms；遵守显式 `tabloom.delay`；忽略超时 |
| `length` | 在「智能」风格下，成员访问（如 `ItemTransfer.`）收紧为 1 行，函数/类头停顿扩充至多行并按语法边界收尾 | 严格遵守显式 `maxLines` / `maxTokens` / `finishBlock`；无法确认闭合时保守截断 |
| `contextBudget` | 当连接近期延迟中位数持续偏高时，先缩减低优先级项目签名预算，再适度收紧远端上下文 | 至少 6 个成功样本；使用中位数抗单次超时毛刺；保留光标附近代码，遵守显式 `prefix`/`suffix` |
| `prefetchBudget` | 当用户显式开启 `tabloom.prefetch` 后，跟踪预取命中率 | 未获用户允许绝不开启；6 次预取后命中率低于 15% 时自动暂停 10 分钟 |

### Adaptive Strategies & Guardrails (English)

Each adaptation strategy starts from stable presets, waits for enough local samples, ignores single-request timeouts, and can be toggled independently under `tabloom.adaptiveControls` (`debounce`, `length`, `contextBudget`, `prefetchBudget`):

- **`debounce`**: Adjusts automatic wait time using median keystroke interval and cancellation rate (min 8 samples, clamped to `[max(80, base-40), min(450, base+150)]`, 0 ms on manual trigger, yields to explicit `tabloom.delay`).
- **`length`**: In `smart` style, tightens member access (e.g. `ItemTransfer.`) to a single line and expands function/class headers up to 8 lines / 256 tokens, always obeying explicit user caps.
- **`contextBudget`**: Uses the median of at least 6 successful latency samples per connection to trim low-priority symbol signatures before outer context, preserving cursor-adjacent code and explicit `prefix`/`suffix`.
- **`prefetchBudget`**: Never activates prefetch unless `tabloom.prefetch` is enabled by the user; pauses prefetch for 10 minutes if hit rate drops below 15% over at least 6 attempts.

---

## Caching, Prefetch & Streaming

### 缓存、预取与流式刷新（中文）

- **LRU 与增量复用**：维护 50 条短期候选缓存（TTL 15 秒，按文档、路由、风格、行数上限与符号版本隔离）。继续沿着灰字输入时直接切片复用剩余部分，不发起新请求。
- **流式节流与原子 Tab 接受**：单行流式中间刷新间隔至少 180 ms，多行流式至少 500 ms（均从上一次显示完成后计时，避免高频 `hide/trigger` 造成多行编辑器上下跳动闪烁），结束时立即刷新最终帧。若用户在 hide/trigger 切换瞬间按 `Tab`，扩展会原子插入当前呈现的快照，避免漏接或错位。
- **依赖失效**：切换连接、暂停、取消信任、撤销项目授权或相关依赖文件变更时，立即中止预热与在途流，丢弃旧候选并阻止迟到响应回填缓存。

### Caching, Prefetch & Streaming (English)

- **LRU & incremental reuse**: Keeps up to 50 recent entries (15s TTL), keyed by document, route, style, line cap, and symbol revision. Typing along the visible suggestion slices the remainder without calling the model.
- **Coalesced streaming & atomic Tab**: Intermediate refreshes wait at least 180 ms for single-line and 500 ms for multi-line suggestions—measured after the previous render completes to prevent `hide/trigger` layout strobing—and flush immediately on completion. Pressing `Tab` during a hide/trigger refresh gap commits the exact displayed snapshot atomically.
- **Invalidation**: Switching profiles, pausing, losing workspace trust, revoking project authorization, or changing dependency declarations immediately cancels in-flight streams and prevents stale cache refills.

---

## Language Truncation & Symbol Resolution

### 语言截断与符号解析（中文）

- **代码块截断**：常规补全在空行处截断；注释生成代码（`tabloom.commentLines`，默认 16 行）和完整/函数头块补全支持保留空行并在确认闭合时收尾。花括号语言追踪字符串与注释外的配对 `{}`；Python 仅在检测到退格到外层缩进或函数体顶层 `return`/`raise`/`pass` 时确认闭合，**绝不伪造闭合括号**。若用户显式限制了 `tabloom.maxLines`，始终严格遵守该上限。
- **FIM 项目符号**：仅适用于受信任的本地 **Java、TypeScript、JavaScript、Python、Go 与 Rust** 项目。
  - **Java / TypeScript / JavaScript**：解析相对导入、本地 `index` 以及授权后通过 `vscode.executeDefinitionProvider` 定位的 `@/`、`~/` 别名与部分再导出。
  - **Python / Go / Rust**：优先通过 VS Code 原生 LSP（`vscode.executeDefinitionProvider`、`vscode.executeTypeDefinitionProvider` 与 `vscode.executeDocumentSymbolProvider`）以 4 路有界并发获取**文件位置与行号范围**，无 LSP 时回退至确定性本地路径解析；**绝不读取或发送 Hover / 文档字符串等语言服务器文本**。每个目标文件均需先通过同工作区校验、软链接逃逸检测与敏感路径过滤后，再从本地源码中清洗提取公开/可见声明头（自动剥离函数体、默认值、Go 结构体标签、Rust 属性、字面量与私有成员），并在输出清洗阶段过滤各语言声明注释回声。
  - 始终跳过跨根软链接、虚拟环境与构建/依赖目录（`node_modules`、`vendor`、`target`、`venv`、`__pycache__`、`site-packages`、`dist`、`build` 等）以及敏感路径（`.env*`、私钥、`.git/config`、`settings.json` 等）。
- **独立授权边界**：项目符号（按文件夹持久化在 VS Code 本地 `workspaceState`）与已打开文件跨文件片段（`tabloom.crossFile`）完全独立，开启其一不会自动开启另一项。仓库内 `.vscode/settings.json` 无法替用户开启 `symbolContext`、`crossFile`、`diagnostics`、`prefetch`、`autoNext`、`usageHistory` 或清空 `excludedLanguages`。

### Language Truncation & Symbol Resolution (English)

- **Block truncation**: Ordinary completions stop at blank lines; comment-to-code (`tabloom.commentLines`, default 16) and full/header block completions preserve blank lines and close at confirmed syntax boundaries. Brace languages track string/comment-aware `{}` pairs; Python confirms closure only on an outer dedent or a top-level `return`/`raise`/`pass`. Delimiters are never invented, and explicit `tabloom.maxLines` caps are strictly enforced.
- **FIM project symbols**: Available only in trusted local **Java, TypeScript, JavaScript, Python, Go, and Rust** workspace folders.
  - **Java / TypeScript / JavaScript**: Resolves relative imports, local `index` files, and opted-in definition locations for `@/` and `~/` aliases and select re-exports inside the same workspace root.
  - **Python / Go / Rust**: Uses VS Code's built-in LSP (`vscode.executeDefinitionProvider`, `vscode.executeTypeDefinitionProvider`, and `vscode.executeDocumentSymbolProvider`) with bounded 4-way concurrency strictly for **file paths and symbol line ranges**, with deterministic local path fallback when no language server is active. **Hover markdown and provider text are never read or serialized.** Every resolved target must pass workspace-root containment, symlink-escape checks, and exclusion rules before local source headers are sanitized (stripping function bodies, default values, Go struct tags, Rust attributes, literals, and private members), and echoed symbol comment headers are suppressed during output cleaning.
  - Always rejects cross-root symlinks, virtual environments and build/dependency directories (`node_modules`, `vendor`, `target`, `venv`, `__pycache__`, `site-packages`, `dist`, `build`, etc.), and sensitive paths (`.env*`, private keys, `.git/config`, `settings.json`).
- **Independent authorization**: Project symbols (stored per folder in VS Code local `workspaceState`) and open-file cross-file snippets (`tabloom.crossFile`) are managed independently. Checked-in repository settings can never enable `symbolContext`, `crossFile`, `diagnostics`, `prefetch`, `autoNext`, `usageHistory`, or strip `excludedLanguages`.

---

## Metrics & 7-Day Local History

### 统计口径与七天本机历史（中文）

- **就绪耗时**：从停止输入到首批可用建议交给编辑器，包含防抖时间，不含屏幕绘制。
- **采纳率**：以交给编辑器的建议批次为分母；当日或会话有效批次不足 3 次时显示「暂无数据」，延迟在无成功样本时显示「暂无数据」。
- **按需请求**：仅统计行内补全触发的按需请求，不含预取、测速与下一处编辑，不作为计费账单。
- **本机七天统计**：`tabloom.usageHistory` 默认关闭。开启后按本机自然日、连接摘要、模型摘要和场景保存计数、字符数及 10 ms 耗时分桶；不保存源码、路径、地址、提示词或密钥。关闭或删除连接时立即清除对应历史。

### Metrics & 7-Day Local History (English)

- **Time to ready**: Measured from edit pause to first usable editor handoff (includes debounce, excludes painting).
- **Acceptance rate**: Accepted suggestions divided by delivered batches; displays **No data yet** when fewer than 3 batches exist (and **No data yet** for latency when no successful samples exist).
- **On-demand calls**: Excludes prefetch, benchmarks, and next edits; not a billing meter.
- **Local 7-day history**: `tabloom.usageHistory` is off by default. When enabled, stores only anonymous daily aggregates (hashed connection/model IDs, counts, characters, 10 ms latency buckets)—never source code, paths, URLs, prompts, or keys. Disabling or deleting a connection immediately erases stored history.
