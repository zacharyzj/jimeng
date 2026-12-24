# 本机镜头后期

在「配音与配乐」生成对白后点击「同步口型」。LatentSync 1.6 默认先执行 RIFE 2× 补帧和 Real-ESRGAN 2× 超分，再同步。两项已完成且没有口型的增强底片会直接复用。也可以在「后期处理 → 画面增强」单独应用减闪等处理。重新制作或撤销增强会移除依赖当前增强底片的口型。单人切到 MuseTalk 后先做口型再增强。

| 处理顺序                 | 用途                                                                                            | 适用范围                                                     |
| ------------------------ | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| [KEEP](keep.md) 人脸修复 | 按人物轨迹局部恢复五官，可调强度                                                                | 仅限非商业用途。过小、遮挡和极端侧脸可能跳过                 |
| 减闪                     | 在 CPU 上平滑异常曝光变化和局部明暗波动                                                         | 保留逐渐变化的光照。遇到闪电、舞台灯等有意闪光，先对比效果   |
| 2× 补帧                  | [RIFE 4.26](https://huggingface.co/Comfy-Org/Frame-Interpolation) 在相邻原帧之间预测一帧        | 帧率翻倍，时长不变。快速遮挡、手指交错和大幅运动可能出现重影 |
| 2× 超分辨率              | [Real-ESRGAN x2plus](https://github.com/xinntao/Real-ESRGAN/releases/tag/v0.2.1) 对每帧分块放大 | 宽高各翻倍。细纹和皮肤可能变平滑，无法保证还原不存在的细节   |

例如，480×854、16 fps、5 秒的镜头同时勾选减闪、补帧和超分后，得到 960×1708、32 fps、160 帧。末帧保持最后半个原帧周期，避免每镜少一帧。分镜分别处理，避免在两个镜头的切点之间补出不相关画面。画面增强会保留视频自带的第一条音轨，转为 AAC。配音和项目配乐仍为独立音轨，连播和导出时再混合。单独下载后期视频不包含这些独立音轨。

## 安装和检查

在 Windows x64 的项目或本机组件目录用 PowerShell 执行。需要 Node.js 22.18+，补帧和超分需要支持 CUDA 13 的 NVIDIA 驱动。首次安装下载固定版本的 ComfyUI 便携环境，建议预留 13 GiB 空间。已安装幕序同目录的便携版时，只额外下载约 90 MB 的两份权重。脚本复用便携版的 Python、PyAV 和原生节点，无需生成视频用的 Wan 权重或额外自定义节点，也不要求启动 ComfyUI 服务。

```powershell
npm run local:postprocess
npm run local:postprocess -- status
npm run local:link
```

如只需要部分功能，可将第一条命令换成以下任意一条。每条命令都可重复执行，已有权重会校验 SHA-256。减闪单独使用时无需下载任何模型。

```powershell
npm run local:postprocess -- setup --part deflicker
npm run local:postprocess -- setup --part interpolate
npm run local:postprocess -- setup --part upscale
```

可选的多人跟踪修脸独立安装，运行 `npm run local:keep`。详见 [KEEP 安装与许可](keep.md)。

登记后重启桌面版。后续在同目录补装权重，可以直接点「刷新组件」。检查结果中的 `restoreFaces`、`deflicker`、`interpolate` 和 `upscale` 分别表示四项的文件及依赖状态，任一项就绪时 `ready` 为 `true`。状态检查不加载显卡。安装后运行时仅在本机读写镜头与模型，按镜头启动独立进程。

两个模型分别存放在 `.local/ComfyUI_windows_portable/ComfyUI/models/` 下的 `frame_interpolation/rife_v4.26.safetensors` 和 `upscale_models/RealESRGAN_x2plus.pth`。模型加载和推理使用 [ComfyUI 原生补帧节点](https://docs.comfy.org/built-in-nodes/FrameInterpolationModelLoader) 和 [原生超分节点](https://docs.comfy.org/built-in-nodes/ImageUpscaleWithModel)。如果文件校验失败，先将报错的权重移出模型目录，再重跑安装命令。网络中断后重跑会复用已校验完成的文件。

## 使用限制

- 适合恒定帧率的单镜 MP4 或 WebM，最长 60 秒，1 至 60 fps，宽高均为偶数，短边 64 至 1080 像素，长边最多 1920 像素。桌面版的单镜输入建议小于 34 MiB，单镜输出上限为 128 MiB。
- 看到显存不足时，先等其他本机生成任务完成再处理，或先只开减闪和补帧。两倍超分会让每帧像素数变成四倍，补帧会再让帧数翻倍。
- 对白或旁白可用 [Qwen3-TTS](qwen-tts.md) 或 [Kokoro](kokoro.md)，在资产页绑定角色音色。背景音乐按 [ACE-Step](ace-music.md) 安装。多人分段采用 [LatentSync 1.6](musetalk.md)。
- 「配音与配乐」可按分镜合成环境音，按集开启中英文字幕并逐镜编辑时间。环境音、字幕参与工作室的连播与导出，不随「下载后期视频」写入单独的增强片段。也可以单独下载环境音 WAV 或本集 SRT。

## 命令行试跑

下面的命令把当前目录的 `input.mp4` 复制到独立临时目录，并保留结果供检查。只选择已安装的功能。输入、输出必须是本机 `.local/jobs` 内的绝对路径，输出使用未占用的 MP4 文件名。

```powershell
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$job = Join-Path (Get-Location) ('.local/jobs/post-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $job | Out-Null
Copy-Item -LiteralPath '.\input.mp4' -Destination $job
@{
  input = Join-Path $job 'input.mp4'
  output = Join-Path $job 'output.mp4'
  deflicker = $true
  interpolate = $true
  upscale = $true
} | ConvertTo-Json -Compress | node scripts/setup-postprocess.mjs run
Get-Item (Join-Path $job 'output.mp4')
```
