# 本机配乐（ACE-Step 1.5 Turbo）

幕序在本机用 ACE-Step 生成纯音乐。提示词和输出音频留在本机。安装需要联网，生成时不启动网页、不登录云服务、也不会切换到付费模型。

## Windows 安装

在项目根目录执行 `npm run local:music` 安装，执行 `npm run local:music -- status` 检查状态。幕序界面支持 10 至 120 秒的整数时长，提示词最多 500 字。

如需单独运行脚本，先准备 `.local/tools/bin/uv.exe` 和 Python 3.11。以下示例使用项目自带解释器，也可用已安装的 `py -3.11` 运行同一脚本。推理使用独立的 `.local/ace-music/venv`，不更改系统 Python。

```powershell
.local/python311/Scripts/python.exe scripts/ace-music.py setup
.local/python311/Scripts/python.exe scripts/ace-music.py status
```

可以将环境安装和模型下载拆开执行。中断后重跑相应步骤，会复用已完成的模型分片、CUDA 安装包和项目内的 pip 缓存。

```powershell
.local/python311/Scripts/python.exe scripts/ace-music.py setup deps
.local/python311/Scripts/python.exe scripts/ace-music.py setup models
```

- `setup deps` 按[官方 Windows 依赖](https://github.com/ace-step/ACE-Step-1.5/blob/2e59c9d00d62c86ddb3d3b779203a20663f001f7/pyproject.toml)安装 PyTorch 2.7.1 和 CUDA 12.8 运行库。需要支持 CUDA 的 NVIDIA 显卡与驱动。完成后检查模块导入和 CUDA 可用性，不生成音频。
- `setup models` 从[官方模型库](https://huggingface.co/ACE-Step/Ace-Step1.5/tree/19671f406d603126926c1b7e2adc169acbcade22)下载约 6.34 GB 权重和配置，含 Turbo、VAE 和必需的 Qwen3 文本编码器。跳过可选的 5 Hz 语言模型。文件存放于 `.local/ace-music/checkpoints`。安装期间还需为依赖、分片和缓存预留磁盘空间，建议至少 25 GB。
- `status` 检查依赖安装标记和模型文件大小，最后一行输出 `{"ready":true,"detail":"..."}` 或未就绪原因。它不加载模型，也不判断实时剩余显存。
- 如发现模型已损坏，先移走报错中指明的文件，再重跑 `setup models`。内存或显存不足时先结束其他本机模型的渲染任务，尤其是 ComfyUI 正在生成视频时。

## 调用约定

`run` 从标准输入读取一个 UTF-8 JSON 对象，最后一行输出 `{"ok":true,"detail":"..."}`。失败时进程返回非零退出码，最后一行包含 `ok: false` 和错误详情。以下示例会实际使用本机 GPU。

```powershell
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$music = Join-Path $PWD ('.local/music/' + [guid]::NewGuid().ToString() + '.wav')
@{
  prompt = 'Quiet cinematic piano, warm strings, slow tempo, instrumental'
  seconds = 15
  output = $music
} | ConvertTo-Json -Compress | .local/python311/Scripts/python.exe scripts/ace-music.py run
```

- `prompt` 为 1 至 2048 字的音乐描述，可以写乐器、情绪、节奏和场景。
- `seconds` 支持 1 至 120 秒。按[官方推理接口](https://github.com/ace-step/ACE-Step-1.5/blob/2e59c9d00d62c86ddb3d3b779203a20663f001f7/docs/en/INFERENCE.md)使用单次单首、8 步采样、纯音乐模式。为减轻短配乐过早收尾的问题，采样时预留 5 秒，并将采样时长限定在 24 至 120 秒之间。输出按指定时长裁切，结尾淡出。
- `output` 必须是本项目 `.local` 内尚不存在的 WAV 绝对路径。生成后写出 48 kHz 双声道、16 位 PCM 文件。每次调用结束后推理进程退出，释放占用的显存。
