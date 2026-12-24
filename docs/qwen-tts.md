# 本机千问中英文台词与旁白

`scripts/qwen-tts.py` 使用 [Qwen 官方 Python 包](https://pypi.org/project/qwen-tts/0.1.1/)。[0.6B CustomVoice](https://huggingface.co/Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice) 提供九种预设音色，[0.6B Base](https://huggingface.co/Qwen/Qwen3-TTS-12Hz-0.6B-Base) 支持使用本人或获授权的录音合成台词。[1.7B CustomVoice](https://huggingface.co/Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice) 可接收语气指令，[Qwen3-ForcedAligner 0.6B](https://huggingface.co/Qwen/Qwen3-ForcedAligner-0.6B) 可根据已知台词和录音给出中文逐字、英文逐词的时间。各模块独立安装，推理均在本机进行，无需 API 密钥。没有 NVIDIA 显卡时可改用 [Kokoro CPU 音色](kokoro.md)。

## 安装

适用于 64 位 Windows、支持 CUDA 12.8 的 NVIDIA 显卡和驱动。运行时使用 Python 3.11、[PyTorch 2.11.0 CUDA 12.8](https://pytorch.org/get-started/previous-versions/) 和 PyTorch SDPA。在项目根目录的 PowerShell 中执行 `npm run local:speech` 即可安装，`npm run local:speech -- status` 可查看状态。

使用参考录音时，执行 `npm run local:speech -- setup --part clone` 安装 Base 和所需依赖。该命令也可以用于重新校验 Base。已安装 CustomVoice 时会复用运行环境，并复用逐一校验通过的分词器等相同文件，只需额外下载约 1.83 GB。首次安装桌面组件后执行 `npm run local:link` 并重启工作室。

默认安装仅包含 0.6B CustomVoice 和配音运行环境。在组件目录按需执行以下命令，安装后重新打开配音面板。

```powershell
npm run local:speech -- setup --part instructed
npm run local:speech -- setup --part align
npm run local:speech -- status
```

| 可选功能 | 文件位置与空间 | 环境 |
| --- | --- | --- |
| 千问 1.7B 语气指令 | `.local/qwen-tts/Qwen3-TTS-12Hz-1.7B-CustomVoice/`，已有 0.6B 时新增权重约 3.83 GB，单独安装模型约 4.52 GB | 复用千问配音 CUDA 环境。显存紧张时分开运行视频渲染和配音 |
| 逐词对齐 | `.local/qwen-align/Qwen3-ForcedAligner-0.6B/`，权重约 1.84 GB，另留运行环境和缓存空间 | 使用独立的 `.local/qwen-align/venv/`、[qwen-asr 0.0.6](https://pypi.org/project/qwen-asr/0.0.6/) 和 PyTorch CPU。与配音使用的 Transformers 版本不同，不混装。推理使用系统内存，不占用视频显存 |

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
& $python scripts/qwen-tts.py setup --part clone
```

如果 Windows 提示 uv 重命名失败，可在当前 PowerShell 窗口设置 `$env:QWEN_TTS_USE_PIP = "1"` 再运行安装命令，改用虚拟环境内的 pip 安装依赖，缓存放在 `.local/qwen-tts/pip-cache/`。已校验的 CUDA 安装包仍会复用。

`status` 的 `ready` 和 `detail` 表示 0.6B CustomVoice 状态，`clone`、`instructed`、`align` 分别表示 Base、1.7B CustomVoice 和逐词对齐的状态，各含 `ready` 和 `detail`。状态探测只检查核心依赖版本、配置摘要与模型文件大小，不加载显卡。重新执行相应的分项安装命令可完整校验文件。旧组件目录未识别新功能时，先同步更新 `scripts/setup-local.mjs` 和 `scripts/qwen-tts.py`。

## 角色与旁白

每条台词单独提交，将角色固定到同一音色。普通话可选 `Vivian`（明亮女声）、`Serena`（苏瑶 · 温柔女声）或 `Uncle_Fu`（醇厚男声）。`Dylan` 带北京口音，`Eric` 带四川口音。另有 `Ryan`、`Aiden`、`Ono_Anna`、`Sohee`，这些音色原生语言为英语、日语或韩语，中文发音可能带口音。千问配音按整条台词选择语言，含汉字按中文合成，其余按英文合成。中英长句可以分开配音。

### 按表演要求配音

在分镜中填写语气和音调，例如“先屏息轻声说，第二个‘停’突然提高音调并加重，句尾迅速收住”。在配音面板选好千问预设音色，勾选「千问 1.7B 语气指令」后生成。指令独立于台词传递，避免被当作对白朗读。两款 CustomVoice 保留相同的音色 ID，不同模型和表演指令仍可能影响听感，建议先对同一句台词试听。

未勾选时继续走现有配音流程。多人对白中，Kokoro 和授权参考音保持各自的配音方式。上传的干声可直接做对齐。调用 `POST /api/sound` 时，`kind: "speech"` 搭配 `voice`、`text` 和可选的 `instruct`。带指令时仅接受千问预设 ID，指令限 1 至 400 字。如果组件缺失或音色不支持，接口会明确报错，避免替换音色。

### 让字幕和动作跟随录音

勾选「逐词对齐」后，用每段台词的实际录音和原文计算时码。对齐器按已知文字找时间，无法判断漏读、错读或说话人身份。请去除说话人名字、括号中的表演备注及环境声说明。没有组件、对齐失败或时码不可信时，工作室使用实测发声区间或保留原时码。非语言惊叫按录音的起止处理。

`POST /api/sound` 使用 `kind: "align"`、`text`、`audio`（WAV 数据 URL）和可选的 `language`（`Chinese` 或 `English`）。单次限 4000 字、120 秒、单声道或双声道 16 位 PCM WAV。返回 `words` 数组，每项含 `text`、`start` 和 `end`，单位为相对本段音频起点的秒。服务为每个任务创建 `.local/jobs/align-*/speech.wav`，只把本机解码的波形传给对齐器，任务结束后清理。该接口不生成语音，也不改写录音。

### 使用授权参考音频

请使用 3 至 20 秒的清晰单人录音，避开背景音乐、混响和其他人声。填写录音中实际说出的原文可让模型同时参考声学特征和文字。留空时使用 [千问的仅音色模式](https://github.com/QwenLM/Qwen3-TTS#voice-clone)，音色相似度可能降低。未安装 Base 时会提示安装，不会自动改用其他音色。

工作室把录音转换为 24 kHz 单声道 16 位 PCM WAV。绑定到角色的录音保存在本机工程中。合成时，`POST /api/sound` 使用 `kind: "speech"`、`text`、`reference`（`data:audio/wav;base64,` 开头）和可选的 `referenceText`，台词与参考原文各限 600 字。服务将参考音频写入独立任务目录的 `reference.wav`，完成或取消后清理临时目录。Python 只读取输出文件同目录下的该文件，并将 PCM 数组传给模型。参考音频及其原文不会发往外部服务。

### 命令行生成预设声音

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
