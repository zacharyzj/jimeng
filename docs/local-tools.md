# 幕序 Windows 本机组件安装工具包

双击幕序 EXE 即可打开工作室。需要用本机显卡生成图片、视频、配音、口型或配乐时，再安装相应组件。工具包包含安装脚本和说明，运行安装命令时会联网下载运行环境与模型。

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
| 台词与旁白     | `npm run local:speech` | Qwen3-TTS 预设音色                      |
| 视频口型同步   | `npm run local:sync`   | MuseTalk 1.5                            |
| 纯音乐配乐     | `npm run local:music`  | ACE-Step 1.5 Turbo                      |

图片和视频共用一份 ComfyUI。已有本机 ComfyUI 服务且模型齐全时，可启动原服务，再到幕序的「模型接入」刷新状态。工作室会检测本机 8188 和 8000 端口。

## 连接桌面版

装好所需组件后，在同一个 PowerShell 窗口执行一次以下命令。

```powershell
npm run local:link
```

命令会将安装位置登记在当前 Windows 用户的 `%LOCALAPPDATA%\MuxuStudio\local-components.json`。随后双击幕序 EXE。使用图片或视频时，在「模型接入」启动本机 ComfyUI，点击「刷新状态」，再到「生成设置」或项目的「助手分工」选择对应的 ComfyUI 模型。

请保留整个安装目录，包括 `.local`、`scripts` 和 `package.json`。Python 虚拟环境可能保存绝对路径。若必须更换位置，请在新位置重新安装所需组件，重新执行 `npm run local:link` 后再启动幕序。

## 检查与恢复

- 安装中断时，检查网络和剩余空间，重新执行对应安装命令。ComfyUI 模型下载会复用已完成的分片。若解压 ComfyUI 失败，可安装 64 位 7-Zip 后重试。
- 查看声音组件状态可运行 `npm run local:speech -- status`、`npm run local:sync -- status` 或 `npm run local:music -- status`。输出中的 `ready` 为 `true` 表示检测已通过。
- 配音、口型同步和配乐的使用说明分别在工具包的 `docs/qwen-tts.md`、`docs/musetalk.md` 和 `docs/ace-music.md`。这些说明中的项目根目录就是当前工具包目录。
- 确认本机有足够的显存再开始渲染。可先用一张图片或一段 480p 短镜头检查效果。首帧和生成文件可能保留在 `.local\ComfyUI_windows_portable\ComfyUI` 下的 `input` 和 `output` 目录。不要将装好模型的整个文件夹作为安装包分享。
