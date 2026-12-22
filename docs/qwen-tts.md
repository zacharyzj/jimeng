# 本机中文台词与旁白

`scripts/qwen-tts.py` 使用 [Qwen3-TTS 0.6B CustomVoice](https://huggingface.co/Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice) 和 [Qwen 官方 Python 包](https://pypi.org/project/qwen-tts/0.1.1/)。每次请求仅使用指定的官方预设音色。台词在本机处理，无需 API 密钥。

## 安装

适用于 64 位 Windows、支持 CUDA 12.8 的 NVIDIA 显卡和驱动。运行时使用 Python 3.11、[PyTorch 2.11.0 CUDA 12.8](https://pytorch.org/get-started/previous-versions/) 和 PyTorch SDPA。在项目根目录的 PowerShell 中执行 `npm run local:speech` 即可安装，`npm run local:speech -- status` 可查看状态。

如果项目内已有 `.local/tools/bin/uv.exe` 和 `.local/python311/Scripts/python.exe`，也可直接使用下面的 Python 命令。已安装 Python 3.11 的电脑可用 `py -3.11` 代替 `& $python`。

```powershell
$python = ".\.local\python311\Scripts\python.exe"
& $python scripts/qwen-tts.py setup
& $python scripts/qwen-tts.py status
```

模型和分词器合计约 2.5 GB，两个 CUDA 安装包约 2.75 GB。请另留空间用于解压依赖和缓存。模型与独立虚拟环境位于 `.local/qwen-tts/`，语音依赖默认使用独立的 `.local/qwen-tts/uv-cache/`，避免与其他本地组件同时安装时争用文件。安装不修改系统 Python 或 PATH。

可按需分步安装。网络中断后重新执行对应命令，脚本会续传未完成的模型和 CUDA 安装包，并校验大小及上游摘要。其他依赖由 uv 缓存。已完成文件若校验失败，先移走提示的文件再重试。

```powershell
& $python scripts/qwen-tts.py setup --part runtime
& $python scripts/qwen-tts.py setup --part model
```

如果 Windows 提示 uv 重命名失败，可在当前 PowerShell 窗口设置 `$env:QWEN_TTS_USE_PIP = "1"` 再运行安装命令，改用虚拟环境内的 pip 安装依赖，缓存放在 `.local/qwen-tts/pip-cache/`。已校验的 CUDA 安装包仍会复用。

`status` 返回一行含 `ready` 和 `detail` 的 JSON。它检查核心依赖版本与模型文件大小，不加载显卡。重新执行 `setup --part model` 可完整校验模型文件。

## 角色与旁白

每条台词单独提交，将角色固定到同一音色。普通话可选 `Vivian`（明亮女声）、`Serena`（温柔女声）或 `Uncle_Fu`（醇厚男声）。`Dylan` 带北京口音，`Eric` 带四川口音。另有 `Ryan`、`Aiden`、`Ono_Anna`、`Sohee`，这些音色原生语言为英语、日语或韩语，中文发音可能带口音。语种固定为中文。

`run` 从标准输入读取一次 UTF-8 JSON。每条最多 600 字，长句按标点分段。输出必须是项目 `.local/jobs/` 下尚不存在的本机绝对 WAV 路径。示例可在 PowerShell 7 中执行。

```powershell
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$job = "speech-" + [guid]::NewGuid().ToString("N")
$file = Join-Path (Get-Location) ".local/jobs/$job/output.wav"
@{ text = "早上好，今天的故事开始了。"; voice = "Serena"; output = $file } |
  ConvertTo-Json -Compress | & $python scripts/qwen-tts.py run
```

成功后标准输出最后一行是包含 `ok`、`detail` 和 `seconds` 的 JSON，文件为 24 kHz 单声道 16 位 PCM WAV。每次运行结束后进程退出并释放显存。遇到显存不足时先等视频或图片生成结束，再尝试合成。

直接运行脚本时，Qwen 的依赖可能提示找不到 SoX 命令或 FlashAttention。当前 12 Hz CustomVoice 使用自带分词器与 PyTorch SDPA，无需为这些提示单独安装系统程序。以最后一行 JSON 和进程退出码判断是否生成成功。
