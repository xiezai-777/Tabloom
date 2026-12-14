# Tabloom

VS Code 代码补全插件，支持 OpenAI Responses、Chat Completions、Anthropic Messages 和 Ollama。

## 安装与使用

1. 在仓库的 Actions 页面下载最新构建的 `Tabloom-VSIX`，解压后在 VS Code 扩展页选择「从 VSIX 安装」。
2. 按 `F1` 打开「Tabloom: 供应商与模型」，选择协议，填写 Base URL 和 API Key，选择模型后点击「保存并启用」。本机 Ollama 默认无需密钥。
3. 按 `Tab` 接受补全，按 `Esc` 忽略。

> 如果你是API用户，务必使用DeepSeekV4.1Flash这类Flash模型，有条件的情况下，可以本地部署一个Qwen3B模型使用，最好不要使用GPT系列模型，在代码补全时响应通常会较慢
