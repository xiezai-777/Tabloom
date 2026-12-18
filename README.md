# Tabloom

**Press `Tab` to complete code in VS Code with your own API or a local model.**

[简体中文](README.zh-CN.md) · [Install from Marketplace](https://marketplace.visualstudio.com/items?itemName=xieshzai233.tabloom) · [Download VSIX](https://github.com/xiezai-777/Tabloom/releases) · [Advanced settings](https://github.com/xiezai-777/Tabloom/blob/main/docs/advanced.md) · [Report an issue](https://github.com/xiezai-777/Tabloom/issues)

> [!TIP]
> **Choosing a model for faster completions**
>
> - **Cloud API** — Try a Flash model such as **DeepSeek V4.1 Flash** (`deepseek-flash`).
> - **Local deployment** — Start with **Qwen2.5-Coder 3B** (`qwen2.5-coder:3b` in Ollama).
>
> For lower latency, avoid very large models both locally and in the cloud. Smaller models often respond faster as you type.

Type `return orders.` inside `paidOrders`. Tabloom uses the function name and the order type to suggest a filter for paid orders. Press `Tab` while the suggestion is still streaming to accept exactly what you see.

![Tabloom completes the filter for paid orders in TypeScript](.github/demos/tabloom-inline.gif)

## 🪄 Update the caller when a return value changes

Suppose `getProfile()` used to return a name. Now it returns an object with `name` and `id`, so calling `data.toUpperCase()` will fail.

Watch line 9. Tabloom suggests `data.name.toUpperCase()`. Press `Tab` once to jump to the edit and again to apply it. Press `Esc` to keep the original code.

![Tabloom suggests reading data.name before calling toUpperCase](.github/demos/tabloom-next-edit.gif)

Both clips show real responses from DeepSeek’s `deepseek-flash` in VS Code at original speed, including the wait for the model. A script drives the typing, manual triggers and acceptance commands.

## 🚀 Get started

1. Install Tabloom, press `F1` and run **Tabloom: Open Control Panel**.
2. Choose a provider preset, enter your API key if needed, check the endpoint and select **Save and enable**.
3. Open a code file and pause after typing a few lines. Press `Tab` to accept the gray text or keep typing to cancel the suggestion.

**Which provider should I choose?** If you have a DeepSeek API key, try **DeepSeek FIM** with `deepseek-flash`. Fill-in-the-middle (FIM) uses code on both sides of the cursor, which helps when editing an existing function.

**Local models** — Start **Ollama**, **LM Studio**, **llama.cpp** or **vLLM**. Select **Detect local servers** to check the default ports, or pick a preset and select a model. On local HTTP connections without authentication, Tabloom tests two built-in examples without sending project code. It selects FIM if both pass and Chat otherwise. You can override the mode before saving. [Local setup](https://github.com/xiezai-777/Tabloom/blob/main/docs/advanced.md#local-servers)

Tabloom also supports Codestral, SiliconFlow, OpenAI-compatible endpoints and Anthropic. Choose **Chat** if your gateway only supports chat models. [See protocols and endpoint examples](https://github.com/xiezai-777/Tabloom/blob/main/docs/advanced.md#protocols--endpoints)

## ⚡ How quickly do suggestions appear?

Across two short code examples, **192 of 200 requests (96%) produced a first suggestion in under a second**. Of those, 155 were ready within half a second.

| Completion task | Requests | Median (P50) | P95 | Ready within 500 ms |
| --- | ---: | ---: | ---: | ---: |
| TypeScript · Add two numbers | 100 | **365 ms** | 989 ms | 74% |
| Java · Multiply price by quantity | 100 | **376 ms** | 774 ms | 81% |

Tested on Windows on December 16, 2026 using Tabloom 1.9.0’s request handling and streaming FIM with `deepseek-flash` on the official DeepSeek API. We bypassed Tabloom’s cache. Timing includes a fixed 120 ms delay and ends when the first nonempty suggestion is ready, before screen rendering. P95 is the time by which 95% of requests in that group were ready.

Latency varies with the network, model and code length. These examples measure speed only. We did not evaluate correctness or acceptance. [Raw timings (CSV)](https://github.com/xiezai-777/Tabloom/blob/main/docs/benchmark-2026-12-16.csv) · [Method and large-project results](https://github.com/xiezai-777/Tabloom/blob/main/docs/benchmarks.md)

## 🎛️ Choose a completion style

| What you want | Try this |
| --- | --- |
| Finish the current line | **Fast** favors short suggestions. |
| Switch between method names and whole functions | **Smart** (default) keeps member access short and can expand a function body when you pause at its header. |
| Preview a longer implementation | **Full** gives multiline suggestions more room. |

If you use two models, enable **Low latency** to route automatic single-line completions to the faster one. Your main model still handles manual completions, code generated from comments and next edits.

## 💰 Control extra model calls

**Want inline completions only? Choose Economy.** You can still request a next edit with a keyboard shortcut.

| Next-edit mode | When Tabloom requests a prediction |
| --- | --- |
| Economy | Only when you request one. Inline completion stays on. |
| Balanced (default for new installs) | Once after a 1.6-second pause following a qualifying text replacement or structural insertion. |
| Continuous | Also after ordinary edits or after you accept a prediction. |

Automatic predictions may incur extra charges. If you previously turned them off, they stay off after upgrading. Choose **Continuous** to keep receiving follow-up predictions.

**Usage stats** shows requests for inline completions, next edits, connection tests and benchmarks, plus local cache hits. Cost estimates use token counts from the provider when available and text size otherwise. Unfinished and unpriced requests appear separately and are excluded from the amount. [Set model prices and review the calculation](https://github.com/xiezai-777/Tabloom/blob/main/docs/advanced.md#metrics--7-day-local-history)

## 🔒 What code goes to the model?

- **Tabloom starts with the current file only.** Requests go directly to the endpoint you approve. VS Code SecretStorage holds your API key.
- **Enable project symbols per folder.** In supported local FIM projects, Tabloom can include relevant declaration signatures, such as the name and parameters of a method in another file. Supported languages include Java, TypeScript, JavaScript, Python, Go and Rust.
- **Open-file snippets have a separate switch.** Enabling project symbols leaves that switch unchanged. Tabloom excludes sensitive paths such as `.env`, private keys and `.npmrc`.

## ⌨️ Keyboard shortcuts

| Action | Windows / Linux | macOS |
| --- | --- | --- |
| Accept / dismiss | `Tab` / `Esc` | `Tab` / `Esc` |
| Accept the next line only | `Ctrl+Alt+→` | `Cmd+Option+→` |
| Trigger completion | `Ctrl+Alt+Space` | `Cmd+Option+Space` |
| Predict the next edit | `Ctrl+Alt+N` | `Cmd+Option+N` |
| Switch connection | `Ctrl+Alt+M` | `Cmd+Option+M` |

## 💡 Frequently asked questions

**How do I avoid competing Tab suggestions in Cursor or Windsurf?**

Tabloom defaults to manual completion and manual next edits in these editors. Existing user settings still apply. To use Tabloom automatically, turn off the editor’s built-in completions first, then enable automatic completion or next edits in Tabloom.

**Can I keep Copilot Chat?**

Yes. Go to **Advanced settings → Other extensions** and enable **Link Copilot**. Tabloom pauses Copilot suggestions while it runs and leaves chat available.

**Why am I missing suggestions in some places?**

Try triggering a completion manually. If nothing appears, open VS Code’s **Output** panel and select **Tabloom · Completion triggers** to see why Tabloom skipped that position.

**What if FIM returns HTTP 400 or 404?**

Check that both the model and the endpoint support FIM. If your provider only offers a chat endpoint, switch to **Chat** mode.

## Feedback

Tabloom is new, and feedback from everyday use helps the most right now.
If a suggestion was wrong, slow, or missing, please [open an issue](https://github.com/xiezai-777/Tabloom/issues/new/choose). Your provider, model, and editor version help us investigate.
Please leave out API keys and private code.
