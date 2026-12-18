# Tabloom 1.10.0

- 新增 LM Studio、llama.cpp 和 vLLM 预设。可按需检测本机默认端口的模型列表。
- 用内置样例检测后文补全，验证通过后自动选择 FIM。支持 llama.cpp 原生 `/infill` 和 Qwen Coder 标记。

## English

- Added LM Studio, llama.cpp and vLLM presets with on-demand local model discovery.
- Automatically select FIM after verifying suffix-aware completions with built-in examples. Added native llama.cpp infill and Qwen Coder FIM tokens.

# Tabloom 1.9.2

- 在 Cursor 和 Windsurf 中，补全和下一处编辑默认由用户手动触发。已明确设置的自动开关保持不变。
- 在扩展详情页和中英文 README 中添加反馈入口，提供问题报告和功能建议表单，仍可提交空白 issue。

## English

- In Cursor and Windsurf, completions and next edits now default to manual triggers. Explicit user settings still apply.
- Report a bug or suggest a feature from the extension details page or either README. Blank issues remain available.

# Tabloom 1.9.1

- **下一处编辑**新增省钱、均衡、连续三档。自动预测关闭时仍可手动触发。原先开启自动预测的用户默认使用均衡，需要原有连锁行为可选连续。
- **本次会话**按连接统计实际模型请求、重试、缓存命中、Token 和估算费用。支持自定义模型单价，未完成与未定价请求单列。
- **TypeScript 项目上下文**支持从相对 `.js` 导入回退到 `.ts` 和 `.tsx` 源文件。
- **演示与验证**更新两段原速实录、200 次模型响应计时与 Spring Framework、VS Code 本地项目测试。

## English

- Choose Economy, Balanced or Continuous for next edits. Existing opt-outs stay off. Automatic users start with Balanced and can select Continuous for chained edits.
- See per-connection session counts for inline calls, next edits, tests, retries and cache hits. Set model prices to estimate costs in CNY.
- Resolve TypeScript source files behind relative JavaScript imports. Added real-time demos and reproducible latency and project benchmarks.

# Tabloom 1.9.0

- **核心状态机显式结构重构（零行为变更）**：重构 `src/scheduler.js`、`src/next.js`、`src/symbols.js` 与 `src/inline.js`，将散落的闭包状态统一收拢为显式状态对象（`state` / `indexState`），拆出纯函数与具名阶段处理器并消除跨段单字母变量缩写，严格保留既有的并发安全、防闪烁冷却与原子 `Tab` 接受时序。
- **国际化与内部残留清理**：清理 `src/en.json` 中 138 条历史僵尸词条，并将 `test/locale.test.js` 升级为「缺漏 + 死词条」双向静态门禁（同步修正多行带尾逗号 `tr(...)` 扫描盲区）；移除 `src/adaptive.js` 中旧 `opt.adaptiveControls` 兼容分支；将 `src/adapt.js` 更名为职责明确的 `src/snippets.js`。
- **Ollama 思考模型开箱兼容（如 `qwen3`、`deepseek-r1`）**：修复 `src/api.js` 中对本机 Ollama 关闭思考的死代码问题；不再对所有模型盲发 `think: false`（避免 `qwen2.5-coder` 等非思考模型报 HTTP 400），而是在流式或 JSON 响应检测到 `thinking` 字段时立刻中止并带 `think: false` 重试一次，按 `(url, model)` 内存缓存且遇 400 自动自愈。
- **打包瘦身与文档同步**：将 `media/icon.png` 无损视觉优化为 `256×256` 索引色 PNG（100 KB → 2.1 KB）并在 `.vscodeignore` 排除仅网页跳转用的 `docs/`，VSIX 体积从 275 KB 降至约 170 KB；同步清理后的 `README.md` 与 `docs/advanced.md` 至扩展商店。

## English

- **Explicit state-machine refactoring (zero behavior change)**: Refactored `src/scheduler.js`, `src/next.js`, `src/symbols.js`, and `src/inline.js` to consolidate scattered closure variables into explicit state objects, extract pure/stage helpers, and replace single-letter identifiers while preserving concurrency safety, anti-flicker cooldowns, and atomic `Tab` acceptance semantics.
- **i18n & codebase cleanup**: Pruned 138 unused zombie keys from `src/en.json` and upgraded `test/locale.test.js` to a bidirectional gate (missing translations + unused keys, including multiline `tr(...)` calls); removed the leftover `opt.adaptiveControls` branch in `src/adaptive.js`; renamed `src/adapt.js` to `src/snippets.js`.
- **Out-of-the-box Ollama thinking model compatibility (`qwen3`, `deepseek-r1`, etc.)**: Fixed dead `think: false` code in `src/api.js`; avoids sending `think: false` blindly to non-thinking models (which causes HTTP 400 on `qwen2.5-coder`), instead detecting Ollama's `thinking` field on the first chunk/response, immediately retrying once with `think: false`, caching per `(url, model)` in memory, and self-healing if a replaced tag later returns HTTP 400.
- **VSIX slimming & docs sync**: Optimized `media/icon.png` to a crisp `256×256` indexed PNG (100 KB → 2.1 KB) and excluded web-only `docs/` via `.vscodeignore`, shrinking the VSIX from 275 KB to ~170 KB while syncing cleaned `README.md` and `docs/advanced.md`.

# Tabloom 1.8.2

- **配置与代码深度瘦身（30 → 21 项设置，20 → 17 条命令）**：
  - 移除低收益/高竞态功能：`tabloom.candidates`（固定单候选，移除 `showNext` / `showPrevious`）、`tabloom.prefetch`（移除空闲推测预取状态机）以及已被补全风格取代的旧版 `tabloom.adaptive` 学习器（移除 `tabloom.forget` 与面板重置学习按钮）。
  - 收拢冗余开关：`incremental`、`smartTrigger` 与内置自适应调节改为常驻默认行为（显式设置对应参数仍自动覆盖）；移除与连接级「兼容模式」重复的全局 `legacyTokens`；移除命名错位的 `commentLines` / `commentTokens`，注释生成代码与 `next-edit` 统一内部保底（16 行 / `max(maxTokens, 512)`）。老用户 `settings.json` 中的残留旧键会被静默忽略。
- **全仓类型安全与 CI 强校验**：[jsconfig.json](jsconfig.json) 开启全局 `"checkJs": true` 覆盖全部 `src/**/*.js`，并在 GitHub Actions CI 接入 `npm ci && npm run typecheck` 硬卡点。
- **国际化完整性单测**：[test/locale.test.js](test/locale.test.js) 新增源码 `tr(...)` 与 `media/panel.html` `{{...}}` 全量静态扫描，防止中文文案改动后英文翻译静默回退。

## English

- **Streamlined settings & codebase (30 → 21 settings, 20 → 17 commands)**:
  - Removed low-value / high-complexity features: `tabloom.candidates` (fixed single candidate; dropped `showNext` / `showPrevious`), `tabloom.prefetch` (removed speculative prefetch state machine), and the legacy `tabloom.adaptive` learner superseded by completion styles (dropped `tabloom.forget`).
  - Consolidated redundant switches: `incremental`, `smartTrigger`, and built-in adaptation are now always active (while still yielding to explicit user overrides); removed global `legacyTokens` in favor of per-connection **Compatibility** mode; removed misnamed `commentLines` / `commentTokens` in favor of built-in defaults (16 lines / `max(maxTokens, 512)` for comment-to-code and next-edit). Leftover legacy keys in existing `settings.json` files are ignored cleanly.
- **Full-repo type safety in CI**: Enabled global `"checkJs": true` in `jsconfig.json` across all `src/**/*.js` files and added `npm ci && npm run typecheck` to GitHub Actions CI.
- **Automated i18n completeness gate**: Extended `test/locale.test.js` to statically scan every `tr(...)` call in `src/` and `media/` alongside `panel.html` placeholders against `src/en.json`.

# Tabloom 1.8.1

- **多语言 LSP 项目符号扩展至 Python、Go 与 Rust（零新增开关）**：复用现有按工作区文件夹授权的「项目上下文」，借助 VS Code 原生 LSP（定义跳转、类型定义跳转与文档符号结构）配合确定性本地路径回退与 4 路有界并发预热，为 Python、Go、Rust 原生 FIM 补全提供可见函数、类、结构体、接口、Trait、Enum 与方法签名，并补齐多语言声明注释回声过滤。
- **严守安全边界**：LSP 仅用于定位同工作区本地文件与行号范围，绝不读取或外发 Hover/文档字符串；自动拦截 `.venv`/`venv`、`__pycache__`、`site-packages`、`dist-packages`、`vendor`、`target` 与跨根软链接；清洗声明头时剥离函数体、默认值、Go 结构体标签、Rust 属性、字面量及私有成员。
- **下一处编辑超时与自动触发调优（零新增开关）**：不再硬编码 3 秒超时，改为直接复用 `tabloom.timeout`（自动预测上限 12 秒，手动 `Ctrl+Alt+N` 遵守用户超时设置）；自动空闲预测跳过纯空白、回车、单字符删除空白与纯注释行编辑，减少无效大模型请求。
- **修复流式补全高频闪烁**：修正流式刷新冷却在 `hide/trigger` 之前计时导致慢 IPC 下退化为 0 ms 频闪的问题；首次展示不再被第 2 个 token 立即覆盖，单行中间刷新最小间隔提升至 180 ms、多行提升至 500 ms（流结束立即刷新最终帧），显著消除多行灰字上下跳动。
- **代码健壮性与定位收拢**：按语言拆分 LSP 符号模块，为核心 5 个状态机（`inline.js`、`api.js`、`scheduler.js`、`next.js`、`extension.js`）补齐 `@ts-check` 类型检查；同步四段真实 DeepSeek API 录制的 README 演示 GIF，并在 README 顶部与扩展商店简介聚焦「零运行时依赖、安全隔离默认保守、专注纯 Tab 体验（BYOK / 本机 Ollama）」。

## English

- **Multi-language LSP project symbols for Python, Go, and Rust (zero new settings)**: Extends existing per-folder Project Context to Python, Go, and Rust native FIM completions using VS Code's built-in LSP (definition, type definition, and document symbol structure) with bounded 4-way concurrent warmup, deterministic local fallback, and multi-language symbol-header echo suppression.
- **Strict security isolation preserved**: Language servers are queried strictly for verified workspace file paths and symbol line ranges—hover markdown and provider text are never serialized. Blocks `venv`, `__pycache__`, `site-packages`, `dist-packages`, `vendor`, `target`, and cross-root symlinks, while stripping bodies, default values, Go struct tags, Rust attributes, literals, and private members.
- **Refined next-edit timeout & auto-trigger gating (zero new settings)**: Replaces the hardcoded 3-second timeout with `tabloom.timeout` (capped at 12s for automatic predictions, full configured timeout for manual `Ctrl+Alt+N`), and skips idle auto-predictions on pure whitespace, blank newlines, trivial 1-char deletes, and pure comment lines.
- **Eliminated streaming completion flicker**: Fixed refresh cooldown timing so intervals are measured after `hide/trigger` finishes (preventing 0 ms strobing under normal VS Code IPC latency), prevented token #2 from immediately wiping the initial preview, and raised intermediate refresh intervals to 180 ms (single-line) and 500 ms (multi-line) while still flushing immediately on EOF.
- **Hardening & sharper positioning**: Split LSP symbol handling into language modules, enabled `@ts-check` across the 5 core state-machine files (`inline.js`, `api.js`, `scheduler.js`, `next.js`, `extension.js`), updated README demo GIFs recorded against the live DeepSeek API, and focused README and Marketplace summaries on **zero runtime dependencies, strict security isolation by default, and a pure-Tab experience**.

# Tabloom 1.7.0

- 重构控制面板为「开箱即用」单页布局：首页仅保留运行状态、供应商配置、补全风格、下一处编辑预测和项目上下文五项决定，其余高级选项折叠至页面底部。首次连接成功后直接引导回到编辑器按 `Tab` 接受建议，连接失败提供直接修复入口。
- 新增三种补全风格（极速、智能、完整）：切换风格不覆盖底层显式配置（完整保留显式 `false` 和 `0`），存在自定义限制时显示「部分参数已自定义」与查看入口；「恢复智能默认」先预览待清除项及作用范围，保留模型连接、密钥、排除规则、项目授权与隐私选择。
- 下一处编辑预测新装默认开启并在开关旁明确提示额外请求费用，从旧版本升级保留原有行为。项目上下文面板支持多根工作区切换时实时同步当前文件夹授权状态与来源，并提供一键开启/撤销入口。
- 命令面板默认精简为 5 个高频入口，保留全部既有命令 ID、注册逻辑与快捷键绑定。
- 引入可独立开关的自适应防抖、上下文感知长度（成员调用收紧、函数头停顿适度扩展并按语法边界收尾）、延迟感知上下文预算与低命中率自动暂停预取；统计面板首页聚焦今日采纳、采纳率（样本不足显示「暂无数据」）与估算节省输入量。
- 精简中英文 README 首屏结构并新增 DeepSeek 推荐搭配说明，将协议兼容、路由、缓存与截断细节移至 `docs/advanced.md`。

## English

- Redesigned the Control Panel into an out-of-the-box single-page layout with five home decisions (runtime status, model connection, completion style, next-edit prediction, and project context) and collapsible Advanced settings. Ready connections prompt users directly to return to the editor and press `Tab`, and connection failures surface a one-click repair flow.
- Added three completion styles (`fast`, `smart`, `full`). Switching styles never overwrites explicit settings (preserving explicit `false` and `0`); customized caps display a **Some parameters are customized** notice with inspection links, and **Restore Smart defaults** previews every tuning key to clear while preserving connections, keys, exclusions, project authorizations, and privacy choices.
- Next-edit prediction starts enabled on fresh installs with explicit extra-request cost disclosure while upgrades preserve prior behavior. The Project Context card syncs active folder authorization and source live across multi-root workspaces with direct enable/revoke controls.
- Streamlined the Command Palette to 5 primary commands via `menus.commandPalette` while keeping all existing command IDs, registrations, and keybindings intact.
- Added independently toggleable adaptive debounce, context-aware completion length (concise member access, expanded block headers with syntax-boundary closing), latency-aware context budgets, and low-hit-rate prefetch auto-pause. Home stats show today's accepted count, acceptance rate (**No data yet** until sufficient samples arrive), and estimated saved typing.
- Reorganized the bilingual README with a 3-step start and DeepSeek recommended setup guidance, moving protocol, routing, caching, and truncation details into `docs/advanced.md`.

# Tabloom 1.6.1

- FIM 项目符号支持按工作区文件夹单独授权。可通过面板或命令面板管理。新增可延后或永久关闭的使用提示，默认仍不开启。
- 修复除法、正则、嵌套模板字符串和 JSX 标签导致符号缺失的问题。修复 Windows 盘符大小写与工作区软链接路径判断，继续拦截越界链接。
- 通过语言服务辅助解析部分 TS/JS 路径别名和再导出。仅提取工作区内已校验的声明。
- Python 块补全未检测到结束时遵守原行数限制。自动下一处编辑预览在行首空白处保留 Tab 缩进。

## English

- Manage FIM symbol access per workspace folder. A new opt-in prompt can be snoozed or dismissed permanently. The default remains off.
- Fixed missing symbols around division, regular expressions, nested templates and JSX tags. Windows drive-letter case and linked roots now work with workspace boundary checks.
- Use language-service definitions for selected TS/JS aliases and re-exports. Only verified local declarations are included.
- Keep incomplete Python blocks within the line budget and preserve Tab indentation during automatic next-edit previews.

# Tabloom 1.6.0

- 新增「FIM 项目符号」，为 Java 和使用相对导入的 TypeScript、JavaScript 补全提供可见字段与方法签名。支持未打开的源文件，优先使用编辑器中的未保存内容。
- `tabloom.symbolContext` 默认关闭，独立于跨文件片段。开启后，仅在受信任的本地工作区内读取相关文件，向当前 FIM 模型发送筛选后的声明。开启期间普通 FIM 暂停预取。
- 依赖声明发生变化时，旧补全缓存和流式候选随之失效。极速模式最多增加 600 个字符，普通模式最多增加 1200 个字符。

## English

- Added FIM project symbols for Java and relative imports in TypeScript and JavaScript. Tabloom can read unopened files and prefers unsaved editor contents.
- `tabloom.symbolContext` is off by default and independent of cross-file excerpts. When enabled in a trusted local workspace, it sends selected declarations to the current FIM model and pauses FIM prefetch.
- Dependency changes invalidate cached and streaming suggestions. Signature hints are limited to 600 characters in fast mode and 1,200 in normal mode.

# Tabloom 1.5.1

- 下一处编辑预览期间暂停行内补全，Tab 先跳转，再按一次应用。打开文件时，光标在文件起点或空行不自动触发补全。
- 过滤疑似拼行和括号不匹配的预测。开启 `tabloom.autoNext` 后，应用一处会请求下一处，每处单独确认。
- `workbench.reduceMotion` 设为 `auto` 时，在支持的系统上跟随减少动画偏好。

## English

- Pause inline completions during next-edit previews so Tab jumps and applies reliably. Skip automatic suggestions when opening at the file start or on a blank line.
- Reject likely joined statements and unbalanced delimiters. With `tabloom.autoNext` enabled, request one follow-up after each confirmed edit.
- Follow available system motion preferences when `workbench.reduceMotion` is set to `auto`.

# Tabloom 1.5.0

- 修复 IntelliSense 过滤首个流式片段后，后续建议就绪和采纳漏计的问题。
- 注释生成默认严格限行。可选择额外读取最多 4 行，保留模型返回的代码块结尾。
- 新增极速、智能、本地三种配置入口和默认关闭的七天匿名本机统计。
- README 增加 DeepSeek 固定样本实测与复现方法。

## English

- Count the first compatible streamed suggestion and its acceptance after IntelliSense filters earlier chunks.
- Keep strict line limits by default, with up to four optional extra lines for block endings.
- Add three setup paths and opt-in seven-day local usage summaries.
- Document reproducible DeepSeek measurements.

# Tabloom 1.4.5

- 流式补全的中间刷新间隔至少 50 ms，结束时立即显示最终结果，减少高速输出时的闪烁。
- 注释换行生成代码时隐藏纯注释建议。DeepSeek 官方 FIM 连接在此场景使用 Chat 指令，普通补全和第三方网关保持原有端点。

## English

- Space intermediate inline refreshes at least 50 ms apart and flush the final result immediately.
- Hide comment-only suggestions during code generation. Use Chat instructions for comment-to-code on official DeepSeek FIM connections. Regular completions and third-party endpoints keep their existing routes.

# Tabloom 1.4.4

- 新图标和中英文界面。面板版本随扩展更新，官方 DeepSeek 旧预设迁移到 `deepseek-flash`。
- 注释生成保留空行，默认预算 512 tokens。原生 FIM 只请求一次。流式 Tab 接受当前预览。
- 下一处编辑支持连续多行，Tab 跳转、再按 Tab 应用，Esc 取消。文档变化或 15 秒超时后取消。
- 拆分连接、缓存、补全调度与界面。新增本地采纳统计与建议就绪时间。

## English

- New icon, English and Chinese UI, dynamic version display and updated official DeepSeek presets.
- Preserve blank lines in comment-to-code. Use a separate 512-token budget for comments and next edits. Request one native FIM candidate and commit the presented snapshot.
- Preview contiguous multi-line edits. Tab jumps, a second Tab applies, and Esc dismisses. Edits expire after 15 seconds or document changes.
- Separate connection, cache, scheduling and UI lifetimes. Track acceptance and time to ready locally.

# Tabloom 1.4.3

- 修复第三方网关因模型名含 DeepSeek 而收到额外推理参数、可能返回 HTTP 400 的问题。仅对官方 `https://api.deepseek.com` 自动设置 DeepSeek 参数。
- 新增四段中英文动图演示，展示注释生成代码、插入高亮、下一处编辑和连接延迟。

## English

- Fix potential HTTP 400 errors on gateways by applying DeepSeek reasoning defaults only to the official API, regardless of model name.
- Add four captioned demos to the README and Marketplace overview.

[查看四段演示 / Watch the four demos](https://github.com/xiezai-777/Tabloom#功能演示--demos)

# Tabloom 1.4.2

- DeepSeek 官方 FIM 支持直接填写根地址或 /v1，自动使用 /beta/completions，模型列表使用 /models。
- 修正旧连接自动生成的错误地址，保留密钥和自定义模型列表路径。
- DeepSeek FIM 的下一处编辑改用 /v1/chat/completions，普通补全继续使用 FIM。官方 Chat 请求使用 max_tokens。
- 仅匹配 DeepSeek 官方地址，第三方中转站不会因模型名包含 DeepSeek 而切换端点或参数。

## English

- Resolve the official DeepSeek root and /v1 base URLs to /beta/completions for FIM and /models for model discovery.
- Repair previously generated URLs while preserving credentials and custom model-list paths.
- Route next edits to /v1/chat/completions without changing subsequent FIM requests. Use max_tokens for official DeepSeek Chat requests.
- Scope these changes to the official API so gateways retain their existing endpoint and token parameters.

# Tabloom 1.4.1

- 接受补全后短暂高亮插入内容，保留 VS Code 原生行内建议和流式 Tab 接受。
- 等待首字超过 150 毫秒时显示加载图标，按耗时为延迟数字着色。
- 下一处编辑用虚线标出目标，跳转时短暂高亮。自动预览在 15 秒后过期。
- 平滑面板延迟曲线，增加连接测试成功提示和卡片切换过渡。
- 新增默认开启的 `tabloom.visualEffects`。动画遵循 `workbench.reduceMotion`，面板同时遵循系统减少动态效果偏好。

## English

- Briefly highlight accepted text while keeping native inline suggestions and streaming Tab acceptance.
- Show a loading icon after 150 ms without a first token and color the latency readout by duration.
- Outline the next edit and highlight it on navigation. Automatic previews expire after 15 seconds.
- Smooth the latency chart and add feedback for connection tests and profile changes.
- Toggle feedback with `tabloom.visualEffects` (on by default). Animations respect `workbench.reduceMotion` and the dashboard also honors the system motion preference.

# Tabloom 1.4.0

- 新增 FIM 预设、流式补全、低延迟模型和分模式耗时统计。
- 改善长文件、HTML、CSS 自动触发，修复行首 Tab 和多行缩进，支持注释续写。
- 下一处编辑支持局部匹配和网络重试，应用前可预览。
- 新地址在面板内确认，已保存地址直接保存。加强敏感文件排除、响应大小限制和请求取消。
- 整理源码至 src/，更新中英文使用说明。

## English

- Added FIM presets, streaming suggestions, fast-model routing and per-mode latency metrics.
- Improved automatic triggers in long files, HTML and CSS. Fixed Tab acceptance and multiline indentation.
- Added comment continuation, next-edit anchor matching and network retries.
- Moved connection confirmation into the dashboard and tightened sensitive-file filtering, response limits and cancellation.

# Tabloom 1.3.3

- 增加侧栏导航和连接快捷入口，调整响应统计与窄窗口布局。

# Tabloom 1.3.2

- 重做配置页，跟随 VS Code 主题和字体。

# Tabloom 1.3.1

- 精简配置面板文案，移除页脚，默认折叠快捷键。

# Tabloom 1.3.0

- 新增智能触发、增量复用、预补全、分段接受、多候选、错误感知和注释生成代码。
- 新增项目风格识别与可编辑的补全系统提示词。
- 修复部分多行补全在分号处过早截断的问题。

# Tabloom 1.2.0

- 重新设计模型连接和补全偏好页面，支持深色、浅色和窄窗口。
- 按连接显示最近非空响应的耗时趋势。

# Tabloom 1.1.0

- 新增中文配置面板、多个连接、模型列表、Ollama 原生协议、首字及总耗时统计。
- 新增可选的跨文件上下文、按语言学习建议长度、下一处编辑预测和确认预览。
- 兼容 1.0 的本地连接。保存多个连接后，旧版无法直接读取新配置。

## 1.0.0

支持 OpenAI Responses、Chat Completions 和 Anthropic Messages 行内补全。
