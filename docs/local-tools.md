# 幕序 Windows 本机组件安装工具包

双击幕序 EXE 即可打开工作室。需要用本机显卡生成图片、视频、配音、口型或配乐时，再安装相应组件。工具包包含安装脚本和说明，运行安装命令时会联网下载运行环境与模型。

升级到 0.5.21 时，请等渲染结束并退出幕序，将同版本工具包的 `scripts`、`docs` 和 `package.json` 更新到已登记的独立组件目录，保留原位置的 `.local` 模型和运行环境。使用源码目录作为组件目录时直接更新源码。千问 1.7B 配音需要新版 `scripts/qwen-tts.py` 和 `scripts/setup-local.mjs`。已有 0.6B 用户可以按下表补装表演指令或声线设计模型，保留现有音色与录音。安装位置不变时，重启幕序并刷新组件即可。默认增强口型流程需要 `local:sync`、`local:latentsync` 和 `local:postprocess`。

**只用 MiniMax H3**　可以跳过工具包安装和登记。在已有 ComfyUI Desktop 中备好 H3 模型，启动本机服务，再到幕序「模型接入 → ComfyUI 本机」点「刷新状态」。权重清单和接入步骤见 `docs/local-video-iterations.md`。

逐镜自动校准需要 `scripts/lip_timing.py`，使用 `local:sync` 的 Python 环境在 CPU 上检查独立人声和嘴部开合，无需额外权重。安装后在「配音与配乐」刷新组件，检查「导演自动检查并校准口型」。已有镜头可点「检查并校准本镜」，也可以选择「配音语气」后点「应用到现有配音」。语气处理使用原始 PCM 录音，保留台词时长和分段。看图导演只收到抽帧、文字和统计值，不接收人声录音。证据不足时自动保留原画。

## 准备工作

- 使用 Windows x64 和 NVIDIA 显卡。图片与视频便携版使用 CUDA 13.0，声音组件使用 CUDA 12.8，请确认显卡驱动兼容所需版本。首次安装需要稳定的网络。安装所有组件建议预留至少 120 GiB 磁盘空间。
- 安装 64 位 Node.js 22.18 或更高版本，包含 npm。工具包无需运行 `npm ci`，也无需手动配置系统 Python。
- 从幕序同一版本的 GitHub Release 下载 `local-tools.zip` 结尾的安装包。把整个文件夹解压到长期保留的独立位置，例如 `D:\MuxuTools`。选择有写入权限的短路径，确保当前目录里能看到 `package.json`、`scripts` 和 `docs`。
- 关闭幕序窗口。在解压后的文件夹中打开 PowerShell。以下命令都在此运行。如果 PowerShell 提示无法运行 `npm.ps1`，可把命令开头的 `npm` 换成 `npm.cmd`。

## 按需安装

每次执行一条命令，等上一步完成后再继续。只需要一项功能时，执行对应的一条即可。

| 需要的功能     | 命令                   | 安装内容                                |
| -------------- | ---------------------- | --------------------------------------- |
| 图片与分镜首帧 | `npm run comfy:images` | ComfyUI、Z-Image Turbo、FLUX.2 Klein 4B |
| 本机视频       | `npm run comfy:setup`  | ComfyUI、Wan 2.2 TI2V 5B                |
| 本机语音与骨骼 | `npm run comfy:s2v` | Wan 2.2 S2V 14B、Wav2Vec2、四步适配器和两份权重增量 |
| 本机图生视频   | `npm run comfy:14b`    | ComfyUI、Wan 2.2 I2V A14B Q4_K_M、GGUF 加载器 |
| A14B 加速      | `npm run comfy:lightx2v` | 含上述 A14B 组件及高、低噪声两份 LightX2V LoRA |
| 台词与旁白     | `npm run local:speech` | Qwen3-TTS 预设音色                      |
| 导演指导配音 | `npm run local:speech -- setup --part instructed` | 千问 1.7B CustomVoice，支持连续录制 |
| 按文字设计声线 | `npm run local:speech -- setup --part design` | 千问 1.7B VoiceDesign，按角色设置音色 |
| 逐词对齐 | `npm run local:speech -- setup --part align` | 可选，切分时结合词界和实际停顿 |
| 本机参考音     | `npm run local:speech -- setup --part clone` | Qwen3-TTS Base，支持授权录音 |
| 中英文音色库   | `npm run local:kokoro` | Kokoro 36 个音色，使用 CPU             |
| 视频口型同步   | `npm run local:sync`   | MuseTalk 1.5                            |
| 高清口型同步   | `npm run local:latentsync` | LatentSync 1.6，先安装 MuseTalk 组件 |
| 纯音乐配乐     | `npm run local:music`  | ACE-Step 1.5 Turbo                      |
| 单镜画面增强   | `npm run local:postprocess` | 减闪、RIFE 4.26 补帧、Real-ESRGAN x2plus 超分 |
| 多人视频修脸   | `npm run local:keep` | KEEP 和 YuNet，默认关闭，限非商业用途 |

图片和 Wan 视频共用便携版 ComfyUI。已有本机服务且模型齐全时，可启动原服务，再到「模型接入」刷新状态。图片与 Wan 使用本机 8188 或 8000 端口，H3 还可使用专用端口 8191。工具包不下载 H3 权重。

KEEP 按需下载安装，复用便携版 Python，缺少时会先安装运行环境。首次安装建议预留 14 GiB，另留数 GiB 临时空间。已装便携版可复用原环境。商业制作需另获授权，许可与使用方法见 `docs/keep.md`。

S2V 复用 A14B 的文本编码器和 VAE，另需约 18.3 GB 下载空间。在「视频生成 → ComfyUI 本机」中选择 S2V，按镜头设置参考图和对白，可导入黑底姿态视频或 OpenPose JSON。建议在 16 GB 显卡上用「启动 S2V 优化服务」预留推理显存，先测试 480p、3 秒单镜。四足动物建议从纯语音开始。

A14B 可单独安装。已有 5B 时复用 UMT5，增加约 19.56 GB 下载，建议预留 30 GiB，首次单独安装 A14B 建议预留 50 GiB。脚本会校验两份 Q4_K_M 权重、Wan 2.1 VAE、编码器及固定版本的 ComfyUI-GGUF 与 gguf 0.19.0。内置启动器仅放行通过校验的 `muxu_gguf` 扩展，只注册 `UnetLoaderGGUF`。若使用自定义额外模型路径，请为工作室另装独立便携版。

在已运行的 ComfyUI 上补装 A14B 后，等队列空闲再重启服务并刷新状态。进入「视频生成 → ComfyUI 本机 → 模型」选择 5B 或 A14B。A14B 需要指定一张首帧，或安装 FLUX.2 Klein 4B 后自动合成。建议先用 480p、3 秒单镜试拍。

已有 A14B 时，`npm run comfy:lightx2v` 仅新增约 2.45 GB 下载，两份文件放在便携版的 `ComfyUI/models/loras` 下。刷新状态后选择 A14B，默认使用「LightX2V 加速 · 4 步」。两份 LoRA 和 A14B 需在同一个服务中可用。缺少加速权重时，可在「助手分工」选择标准模式，也可以只在分镜详情将「本镜采样模式」改为「标准 · 20 步」。

## 连接桌面版

首次安装上述任一幕序组件，或重新安装到新目录后，在同一个 PowerShell 窗口执行一次以下命令。仅连接已运行的 ComfyUI 服务时可跳过。

```powershell
npm run local:link
```

命令会将安装位置登记在当前 Windows 用户的 `%LOCALAPPDATA%\MuxuStudio\local-components.json`。随后双击幕序 EXE。使用图片或视频时，在「模型接入」启动本机 ComfyUI，点击「刷新状态」，再到「生成设置」或项目的「助手分工」选择对应的 ComfyUI 模型。

请保留整个安装目录，包括 `.local`、`scripts` 和 `package.json`。Python 虚拟环境可能保存绝对路径。若必须更换位置，请在新位置重新安装所需组件，重新执行 `npm run local:link` 后再启动幕序。

## 检查与恢复

- 安装中断时，检查网络和剩余空间，重新执行对应安装命令。ComfyUI 模型下载会复用已完成的分片。若解压 ComfyUI 失败，可安装 64 位 7-Zip 后重试。
- 查看声音组件状态可运行 `npm run local:speech -- status`、`npm run local:kokoro -- status`、`npm run local:sync -- status` 或 `npm run local:music -- status`。输出中的 `ready` 为 `true` 表示检测已通过。内置音色试听、分镜环境音与字幕无需安装模型。
- 配音、口型同步和配乐的使用说明分别在工具包的 `docs/qwen-tts.md`、`docs/musetalk.md` 和 `docs/ace-music.md`。这些说明中的项目根目录就是当前工具包目录。
- 用 `npm run local:postprocess -- status` 分别检查减闪、补帧和超分。已有便携运行环境时只需额外下载约 90 MB 权重，单用减闪不需权重。分项安装与试跑见工具包的 `docs/postprocess.md`。
- 用 `npm run local:keep -- status` 快速检查人脸修复组件。用 `npm run local:keep -- verify` 校验权重并在 CPU 上加载。重启幕序后到「分镜详情 → 后期处理 → 画面增强」勾选「KEEP 人脸修复」，可单独处理一镜。
- 确认本机有足够的显存再开始渲染。可先用一张图片或一段 480p 短镜头检查效果。首帧和生成文件可能保留在 `.local\ComfyUI_windows_portable\ComfyUI` 下的 `input` 和 `output` 目录。不要将装好模型的整个文件夹作为安装包分享。
