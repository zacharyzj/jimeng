# 本机口型同步

在项目根目录打开 PowerShell，运行以下命令安装或检查 MuseTalk 1.5。

~~~powershell
npm run local:sync
npm run local:sync -- status
~~~

首次运行会下载项目专用的 Python 3.11、uv、CUDA 12.8 版 PyTorch、推理依赖和约 4 GB 权重。建议预留 20 GB 可用磁盘空间，并先关闭其他占用显存较多的程序。运行需要支持 CUDA 12.8 的 NVIDIA 驱动。没有修改系统 PATH 或全局 Python 的步骤。

程序使用本机的 [MuseTalk 1.5 官方代码](https://github.com/TMElyralab/MuseTalk/tree/69963839c0cdb66f63a6530c98a329dc3015138b) 和 [模型权重](https://huggingface.co/TMElyralab/MuseTalk)。安装脚本只下载推理所需的源码、许可和模型，按固定版本逐项校验。代码、虚拟环境和模型位于项目的 `.local/musetalk/`，同项目的语音组件和口型组件可复用已校验的 PyTorch 安装包、uv 缓存与 Python 解释器。首次安装需要联网，处理镜头时使用本地模型。

## 选择素材

1. 先生成或选择有清晰单人正脸的视频，再准备本镜头的配音。尽量避免遮嘴、远景、多人同框和频繁切换人物。
2. 使用工作室的口型同步功能。程序按照输入画幅、帧数和时长生成 H.264 MP4，使用配音作为 AAC 音轨。原视频的声音不会保留。
3. 配音短于镜头时，末尾补静音。超出镜头 50 毫秒以上会提示调整时长，避免截掉台词。若有多张大小相近的脸或短暂遮挡，相关帧沿用原画面。能明确定位人脸的帧不足五分之一时，任务会失败并提示更换镜头。

这个版本沿用官方 Whisper Tiny 音频特征、VAE、UNet、面部分割与下颌融合。为兼容 Windows 上的新版 CUDA，使用 [OpenCV YuNet](https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet) 检测人脸及关键点，省去 DWPose 和需要编译的 MMCV 扩展。不同定位方法会影响裁剪位置，侧脸、动漫角色和小脸的识别效果可能受限。推理使用半精度，先释放 Whisper 显存，再逐帧处理。视频编解码通过 [PyAV](https://pyav.org/docs/stable/overview/installation.html) 自带的 FFmpeg 库完成。

人脸分割所需的 ResNet 参数直接从完整的 BiSeNet 权重中提取。这样可以保留 PyTorch 的 `weights_only=True` 检查，也无需另行安装旧 TAR 格式的 ResNet 权重。

## 恢复安装

若安装中断，可重新运行同一命令。已校验的文件和完整下载分片会保留。如果出现校验失败，请按终端显示的文件名移走损坏文件或对应分片目录后重试。不要同时启动两次相同组件的安装。

首次引导完成后也可以分项执行。

~~~powershell
.\.local\python311\Scripts\python.exe scripts/musetalk.py setup --part source
.\.local\python311\Scripts\python.exe scripts/musetalk.py setup --part runtime
.\.local\python311\Scripts\python.exe scripts/musetalk.py setup --part model
.\.local\python311\Scripts\python.exe scripts/musetalk.py status
~~~

## 工作室调用约定

`status` 的最后一行标准输出为 JSON，包含 `ready` 和 `detail`。检查范围包括运行环境安装记录、推理源码和权重文件大小。完整模型哈希在安装和每次推理前验证。

`run` 从标准输入读取 UTF-8 JSON，包含 `video`、`audio` 和 `output` 三个绝对路径。工作室负责在项目 `.local/jobs/sync-<随机编号>/` 中创建独立目录，放入 `input.mp4` 或 `input.webm` 与 `speech.wav`。输出限定为同目录中尚不存在的 `output.mp4`。成功时最后一行 JSON 的 `ok` 为真，失败时为假并以非零状态退出。工作室读取成片后清理本次任务目录。
