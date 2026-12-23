# Kokoro 本机中英文音色

Kokoro 使用 [sherpa-onnx 的 Kokoro v1.0 中英文模型](https://k2-fsa.github.io/sherpa/onnx/tts/pretrained_models/kokoro.html)，在 Windows x64 的 CPU 上运行。它与千问使用独立的 Python 环境，可以单独安装，不需要 CUDA、显卡或 API 密钥。

## 安装和检查

在项目或组件目录的 PowerShell 中执行以下命令。

```powershell
npm run local:kokoro
npm run local:kokoro -- status
```

桌面版首次安装组件后执行 `npm run local:link` 并重启工作室，后续增加组件可直接刷新状态。运行环境和模型保存在 `.local/kokoro/`。首次下载模型压缩包约 350 MB，另有约 21 MB 的 [sherpa-onnx 2.0.4](https://pypi.org/project/sherpa-onnx/2.0.4/) 组件和 Python 3.11 运行环境。建议预留 1.5 GB 磁盘空间。

脚本会校验模型压缩包及 Windows 依赖的 SHA-256，首次安装时解压到 `.local/kokoro/kokoro-multi-lang-v1_0/`。安装与生成前会检查所需模型、音色表和词典摘要，状态检查只核对版本和文件大小。下载中断后可重跑安装命令。遇到校验失败时，先移走提示的损坏文件或不完整的模型目录再重试。

## 使用

在角色音色或配音面板选择 Kokoro，输入中文或英文台词。工作室开放 [v1.0 音色表](https://github.com/k2-fsa/sherpa-onnx/blob/master/scripts/kokoro/v1.0/generate_voices_bin.py) 中的 36 种中英文音色。建议选择与台词语言相符的音色。需要使用授权录音时，请安装 [千问 Base](qwen-tts.md)。

| 音色 | 女声编号 | 男声编号 |
| --- | --- | --- |
| 普通话 | 45–48 | 49–52 |
| 美式英语 | 0–10 | 11–19 |
| 英式英语 | 20–23 | 24–27 |

`/api/sound-status` 中的 `kokoro.ready` 表示本机可用状态。调用 `POST /api/sound` 时传入 `{"kind":"speech","voice":"kokoro:45","text":"这段台词由本机合成。" }`。每次最多 600 字，输出为 24 kHz 单声道 16 位 PCM WAV。台词在本机处理。
