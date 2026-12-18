# Tabloom

**用自己的 API 或本地模型，在 VS Code 里按 `Tab` 补全代码。**

[English](README.md) · [安装扩展](https://marketplace.visualstudio.com/items?itemName=xieshzai233.tabloom) · [下载 VSIX](https://github.com/xiezai-777/Tabloom/releases) · [高级设置](https://github.com/xiezai-777/Tabloom/blob/main/docs/advanced.md) · [反馈问题](https://github.com/xiezai-777/Tabloom/issues)

> [!TIP]
> **想让补全更快，怎么选模型？**
>
> - **云端 API**：优先选择 **DeepSeek V4.1 Flash**（`deepseek-flash`）这类 Flash 模型。
> - **本地部署**：推荐 **Qwen2.5-Coder 3B**（Ollama 中填写 `qwen2.5-coder:3b`）。
>
> 无论使用云端 API 还是本地部署，如果更看重补全速度，建议尽量避开参数量过大的模型。较小的模型通常能更快给出建议。

写到 `return orders.`，Tabloom 根据函数名和订单类型补出筛选条件。灰字还在生成时，按 `Tab` 就能接受当前看到的部分。

![在 paidOrders 函数中补全筛选已支付订单的条件](.github/demos/tabloom-inline.gif)

## 🪄 改了返回值，顺手改掉调用方

原来 `getProfile()` 直接返回名字。现在它返回包含 `name` 和 `id` 的对象，调用方的 `data.toUpperCase()` 也得跟着改。

看第 9 行。Tabloom 建议先取 `data.name` 再转大写。按一次 `Tab` 跳到修改处，再按一次应用。想保留原文，按 `Esc` 即可。

![返回值变成对象后，Tabloom 建议将调用方改成 data.name.toUpperCase()](.github/demos/tabloom-next-edit.gif)

两段均为 VS Code 原速实录，使用 DeepSeek 官方 `deepseek-flash`。脚本驱动输入、手动触发和采纳，保留模型等待时间。

## 🚀 第一次使用

1. 安装 Tabloom，按 `F1` 运行 **Tabloom: 打开控制面板**。
2. 选择供应商预设，按需填写 API Key，核对请求地址，点击**保存并启用**。
3. 回到代码文件，输入几行代码后稍作停顿。看到灰字就按 `Tab`，继续输入则会取消旧建议。

**不知道选哪个连接？** 如果你已经有 DeepSeek API Key，可以先用 **DeepSeek FIM** 和 `deepseek-flash`。FIM 会参考光标前后的代码，适合在已有函数中间补写。

**本地模型**：启动 **Ollama、LM Studio、llama.cpp 或 vLLM**，点击「检测本地服务」查看可用的默认端口，也可以直接选择预设和模型。对于免认证的本机 HTTP 连接，Tabloom 会用两段内置样例检测 FIM，不发送项目代码。两次都通过就切换到 FIM，否则选择 Chat。保存前可以手动调整。[本地配置说明](https://github.com/xiezai-777/Tabloom/blob/main/docs/advanced.md#local-servers)

也支持 Codestral、硅基流动、OpenAI 兼容接口和 Anthropic。只提供对话接口的网关可选 **Chat**。[查看协议和地址示例](https://github.com/xiezai-777/Tabloom/blob/main/docs/advanced.md#protocols--endpoints)

## ⚡ 多久能看到灰字？

两组短代码共测了 200 次，**192 次（96%）不到 1 秒就有了首个建议**，其中 155 次在半秒内就绪。

| 补全场景 | 请求数 | 中位数 (P50) | P95 | 500 ms 内就绪 |
| --- | ---: | ---: | ---: | ---: |
| TypeScript · 两数相加 | 100 | **365 ms** | 989 ms | 74% |
| Java · 单价乘数量 | 100 | **376 ms** | 774 ms | 81% |

2026-12-16 在 Windows 上使用 Tabloom 1.9.0 的请求逻辑，直连 DeepSeek 官方 `deepseek-flash`，采用流式 FIM，绕过扩展缓存。计时包含 120 ms 固定等待，截止到首个非空候选就绪，不含屏幕绘制。P95 表示这一组中 95% 的请求在该时间内就绪。

网络、模型和代码长度都会影响等待时间。这两组样本只测速度，未评估正确率或采纳率。[逐次计时 CSV](https://github.com/xiezai-777/Tabloom/blob/main/docs/benchmark-2026-12-16.csv) · [测试方法与大项目结果](https://github.com/xiezai-777/Tabloom/blob/main/docs/benchmarks.md)

## 🎛️ 按你的习惯补全

| 写代码时的偏好 | 建议配置 |
| --- | --- |
| 经常只想补完一行 | 选**极速**，优先给出简短建议 |
| 有时补方法名，有时补整个函数 | 选默认的**智能**，在成员访问处收短，在函数头停顿时适当展开 |
| 更喜欢一次预览一段实现 | 选**完整**，给多行代码留出更多空间 |

有两个模型可用时，可以打开**低延迟补全**。日常自动单行补全交给快速模型，手动补全、注释生成和下一处编辑保留给主模型。

## 💰 自己决定什么时候多发一次请求

**只想要行内补全？选「省钱」即可。** 需要预测下一处修改时，仍然可以用快捷键手动触发。

| 下一处编辑 | 什么时候请求模型 |
| --- | --- |
| 省钱 | 仅手动触发预测，普通行内补全照常工作 |
| 均衡（新安装默认） | 替换一段文本或一次插入一段结构性代码后，停顿 1.6 秒预测一次 |
| 连续 | 普通编辑停顿或接受预测后，也会继续预测 |

自动预测可能额外计费。之前已关闭自动预测的用户升级后保持关闭，习惯连续预测的用户可选「连续」。

在「使用统计」里，你能看到行内补全、下一处编辑、连接测试与测速的请求次数，以及本地缓存命中次数。费用优先用供应商返回的 Token 数计算，缺失时按文本大小估算。未完成或未定价的请求单独列出，不计入金额。[设置模型单价与了解统计口径](https://github.com/xiezai-777/Tabloom/blob/main/docs/advanced.md#metrics--7-day-local-history)

## 🔒 哪些代码会发给模型？

- **默认只用当前文件。** 请求直达你确认的模型地址。API Key 保存在 VS Code 的 SecretStorage 中。
- **项目符号按文件夹授权。** 在受支持的本地 FIM 项目中，Tabloom 可以提取相关声明签名，例如另一个文件里定义的方法名和参数。支持 Java、TypeScript、JavaScript、Python、Go 和 Rust。
- **跨文件片段单独开启。** 授权项目符号不会自动发送其他已打开文件的代码片段。`.env`、私钥和 `.npmrc` 等敏感路径默认排除。

## ⌨️ 常用快捷键

| 操作 | Windows / Linux | macOS |
| --- | --- | --- |
| 接受建议 / 忽略建议 | `Tab` / `Esc` | `Tab` / `Esc` |
| 只接受下一行 | `Ctrl+Alt+→` | `Cmd+Option+→` |
| 手动补全 | `Ctrl+Alt+Space` | `Cmd+Option+Space` |
| 预测下一处编辑 | `Ctrl+Alt+N` | `Cmd+Option+N` |
| 切换连接 | `Ctrl+Alt+M` | `Cmd+Option+M` |

## 💡 常见问题

**在 Cursor 或 Windsurf 里，怎样避免两套建议抢 Tab？**

在这两个编辑器中，Tabloom 默认只手动触发补全和下一处编辑，已明确设置的开关仍然生效。如果想让 Tabloom 自动建议，请先关闭编辑器自带的补全，再在 Tabloom 面板开启自动补全或自动预测。

**能保留 Copilot 聊天吗？**

可以。在「高级设置 → 补全冲突管理」打开「联动 Copilot」。Tabloom 运行时会暂停 Copilot 的补全建议，聊天仍可用。

**有些地方为什么不出灰字？**

先手动触发一次。如果仍无建议，打开 VS Code 的「输出」面板，选择「Tabloom · 补全触发」，查看该位置被跳过的原因。

**FIM 返回 400 或 404 怎么办？**

检查模型和地址是否都支持 FIM。如果供应商只提供对话接口，切换到 Chat 模式。

## 反馈

Tabloom 刚起步，现阶段最有帮助的是日常使用中的反馈。
如果补全建议有误、来得太慢或没有出现，欢迎[提交 issue](https://github.com/xiezai-777/Tabloom/issues/new/choose)。附上供应商、模型和编辑器版本，能帮助我们排查问题。
请勿提供 API Key 或私有代码。
