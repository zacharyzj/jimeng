# 本机千问中英文台词与旁白

`scripts/qwen-tts.py` 使用 [Qwen 官方 Python 包](https://pypi.org/project/qwen-tts/0.1.1/)。[0.6B CustomVoice](https://huggingface.co/Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice) 提供九种预设音色，[0.6B Base](https://huggingface.co/Qwen/Qwen3-TTS-12Hz-0.6B-Base) 支持使用本人或获授权的录音合成台词。[1.7B CustomVoice](https://huggingface.co/Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice) 可接收语气指令，[Qwen3-ForcedAligner 0.6B](https://huggingface.co/Qwen/Qwen3-ForcedAligner-0.6B) 可根据已知台词和录音给出中文逐字、英文逐词的时间。各模块独立安装，推理均在本机进行，无需 API 密钥。没有 NVIDIA 显卡时可改用 [Kokoro CPU 音色](kokoro.md)。

## 安装

适用于 64 位 Windows、支持 CUDA 12.8 的 NVIDIA 显卡和驱动。运行时使用 Python 3.11、[PyTorch 2.11.0 CUDA 12.8](https://pytorch.org/get-started/previous-versions/) 和 PyTorch SDPA。在项目根目录的 PowerShell 中执行 `npm run local:speech` 即可安装，`npm run local:speech -- status` 可查看状态。

使用参考录音时，执行 `npm run local:speech -- setup --part clone` 安装 Base 和所需依赖。该命令也可以用于重新校验 Base。已安装 CustomVoice 时会复用运行环境，并复用逐一校验通过的分词器等相同文件，只需额外下载约 1.83 GB。首次安装桌面组件后执行 `npm run local:link` 并重启工作室。

默认安装包含运行环境、1.7B CustomVoice 和兼容旧流程的 0.6B CustomVoice。已有 0.6B 可用第一条命令补装 1.7B。需要按文字设计年龄感和音色时再安装 VoiceDesign。逐词对齐单独安装。安装后重新打开配音面板。

```powershell
npm run local:speech -- setup --part instructed
npm run local:speech -- setup --part design
npm run local:speech -- setup --part align
npm run local:speech -- status
```

| 可选功能 | 文件位置与空间 | 环境 |
| --- | --- | --- |
| 千问 1.7B 语气指令 | `.local/qwen-tts/Qwen3-TTS-12Hz-1.7B-CustomVoice/`，已有 0.6B 时新增权重约 3.83 GB，单独安装模型约 4.52 GB | 复用千问配音 CUDA 环境。显存紧张时分开运行视频渲染和配音 |
| [千问 1.7B VoiceDesign](https://huggingface.co/Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign) | `.local/qwen-tts/Qwen3-TTS-12Hz-1.7B-VoiceDesign/`，已有千问模型时新增约 3.83 GB | 复用千问配音 CUDA 环境 |
| 逐词对齐 | `.local/qwen-align/Qwen3-ForcedAligner-0.6B/`，权重约 1.84 GB，另留运行环境和缓存空间 | 使用独立的 `.local/qwen-align/venv/`、[qwen-asr 0.0.6](https://pypi.org/project/qwen-asr/0.0.6/) 和 PyTorch CPU。与配音使用的 Transformers 版本不同，不混装。推理使用系统内存，不占用视频显存 |

如果项目内已有 `.local/tools/bin/uv.exe` 和 `.local/python311/Scripts/python.exe`，也可直接使用下面的 Python 命令。已安装 Python 3.11 的电脑可用 `py -3.11` 代替 `& $python`。

```powershell
$python = ".\.local\python311\Scripts\python.exe"
& $python scripts/qwen-tts.py setup
& $python scripts/qwen-tts.py status
```

默认模型和共享分词器合计约 6.34 GB，两个 CUDA 安装包约 2.75 GB。请另留空间用于解压依赖和缓存。模型与独立虚拟环境位于 `.local/qwen-tts/`，语音依赖默认使用独立的 `.local/qwen-tts/uv-cache/`。安装不修改系统 Python 或 PATH。

可按需分步安装。网络中断后重新执行对应命令，脚本会续传未完成的模型和 CUDA 安装包，并校验大小及上游摘要。其他依赖由 uv 缓存。已完成文件若校验失败，先移走提示的文件再重试。

```powershell
& $python scripts/qwen-tts.py setup --part runtime
& $python scripts/qwen-tts.py setup --part model
& $python scripts/qwen-tts.py setup --part clone
```

如果 Windows 提示 uv 重命名失败，可在当前 PowerShell 窗口设置 `$env:QWEN_TTS_USE_PIP = "1"` 再运行安装命令，改用虚拟环境内的 pip 安装依赖，缓存放在 `.local/qwen-tts/pip-cache/`。已校验的 CUDA 安装包仍会复用。

`status` 的 `ready` 和 `detail` 表示 0.6B CustomVoice 状态，`clone`、`instructed`、`design`、`align` 分别表示 Base、1.7B CustomVoice、1.7B VoiceDesign 和逐词对齐的状态，各含 `ready` 和 `detail`。状态探测只检查核心依赖版本、配置摘要与模型文件大小，不加载显卡。重新执行相应的分项安装命令可完整校验文件。旧组件目录未识别新功能时，先同步更新 `scripts/setup-local.mjs` 和 `scripts/qwen-tts.py`。

## 角色与旁白

每条台词单独提交，将角色固定到同一音色。普通话可选 `Vivian`（明亮女声）、`Serena`（苏瑶 · 温柔女声）或 `Uncle_Fu`（醇厚男声）。`Dylan` 带北京口音，`Eric` 带四川口音。另有 `Ryan`、`Aiden`、`Ono_Anna`、`Sohee`，这些音色原生语言为英语、日语或韩语，中文发音可能带口音。千问配音按整条台词选择语言，含汉字按中文合成，其余按英文合成。中英长句可以分开配音。

### 按表演要求配音

**同角色连续录制，按分镜拆分** 默认开启。要让同一个角色的多句对白听起来连贯，先在资产中绑定音色，再用「本集先配音并调整时长」。只点单镜配音时，合录范围限于本镜，手动选择的语气仍按句处理。

1. 在「资产 → 角色音色」绑定千问预设，可填写最多 80 字的声线设定，如“年近六旬的老嬷嬷，低沉微哑，咬字清楚，语气威严”。同名角色的不同造型共享设置。需要脱离预设重新设计声音时启用 VoiceDesign。此时实际音色由描述决定，预设仅在关闭设计模式后使用。声线描述决定随机种子，台词和情绪的变化仍可能影响听感。
2. 在生成视频前打开「分镜详情 → 配音与配乐」。1.7B 就绪后默认启用，选择「跟随导演与剧情」会把本镜文字、声线设定与相邻镜头提示交给项目的导演 Agent。语音和参考音频留在本机。手选语气优先，离线演示使用本地规则。生成后可展开「逐句表演与节奏」查看实际提交的指令与时间。
3. 勾选「先配音，再按自然语速调整镜头时长」处理单镜，或用「本集先配音并调整时长」补齐本集缺少配音的镜头。按实测录音分配整秒时长并保留呼吸、停顿和收尾。单镜不合适时可调整语气后重录。批量按原文和绑定音色逐镜保存，中断后已完成部分保留。已有视频、绑定骨骼、手动字幕和上传录音等会锁定时长。已有配音不会被批量覆盖。
4. 本机 H3 和 Wan 单镜限 3 至 5 秒。超过上限时请按句拆镜再继续录制。系统不会为塞进镜头而压缩语速或截断尾字。确认配音后再进批量视频生成，按需启用配音引导。画外音参与混音，画内人物无需替画外角色说话。

合录时，导演按每个角色出场的顺序编排整段情绪和逐句重音。千问 1.7B CustomVoice 或 VoiceDesign 每次录制最多 8 句，含分隔符最多 116 个字符。中间穿插其他角色的回话时，录音仍按角色分组，拆开后按原顺序写回分镜。两个角色即使用同一预设也分开录。画外对白保留说话人，只有画内台词参与口型同步。

开启逐词对齐且模型可用时，先用词界定位，再找实际停顿。没有可用的对齐结果时，用整段的发声长度、文字和停顿判断句界。没有可靠切点会缩小分组重录，必要时逐句合成。模型或网络报错会停止并保留已保存的镜头。跨组、重录或中断后续录的音色仍可能有差异。展开「逐句表演与节奏」可以核对本镜时间、原录音切点、整段指令和分组重录标记。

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
