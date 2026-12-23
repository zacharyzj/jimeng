# 本机口型同步

在项目根目录打开 PowerShell，运行以下命令安装或检查 MuseTalk 1.5。

~~~powershell
npm run local:sync
npm run local:sync -- status
~~~

首次运行会下载项目专用的 Python 3.11、uv、CUDA 12.8 版 PyTorch、推理依赖和约 4 GB 权重。建议预留 20 GB 可用磁盘空间，并先关闭其他占用显存较多的程序。运行需要支持 CUDA 12.8 的 NVIDIA 驱动。没有修改系统 PATH 或全局 Python 的步骤。

程序使用本机的 [MuseTalk 1.5 官方代码](https://github.com/TMElyralab/MuseTalk/tree/69963839c0cdb66f63a6530c98a329dc3015138b) 和 [模型权重](https://huggingface.co/TMElyralab/MuseTalk)。安装脚本只下载推理所需的源码、许可和模型，按固定版本逐项校验。代码、虚拟环境和模型位于项目的 `.local/musetalk/`，同项目的语音组件和口型组件可复用已校验的 PyTorch 安装包、uv 缓存与 Python 解释器。首次安装需要联网，处理镜头时使用本地模型。

## 默认口型模型 LatentSync 1.6

先安装上面的 MuseTalk 组件，然后在同一目录运行以下命令。

~~~powershell
npm run local:latentsync
npm run local:latentsync -- status
npm run local:postprocess
~~~

安装脚本固定 [ByteDance 官方源码版本](https://github.com/bytedance/LatentSync/tree/a229c3948406bc2cf6eaf4873e662e70c6a04746)，校验压缩包、推理文件和 [LatentSync 1.6 模型](https://huggingface.co/ByteDance/LatentSync-1.6) 的 SHA-256。源码使用 Apache-2.0，权重页面标注 OpenRAIL++。安装时在 `.local/latentsync/` 下载约 5.07 GB 的 U-Net 及约 9 MB 源码，分块缓存和合并文件建议另留至少 12 GB 可用空间。网络中断可重跑原命令。安装后回到工作室点击「刷新组件」。模型缺失时不会自动改用其他模型，也不调用云端。

工作室使用官方 512×512 模型、20 步 DDIM 和 1.5 引导强度。复用已安装的 Whisper Tiny、SD VAE 和本机人脸跟踪器。音频按每帧中心取特征，视频保持原有尺寸、帧数和时长。两路引导预测依次计算，VAE 每次处理两帧。官方[完整推理配置](https://github.com/bytedance/LatentSync#inference)注明 1.6 需要 18 GB 显存，本机适配版已在 RTX 4080 16 GB 上实际生成。高分辨率长片仍可能超出内存或文件限制，建议按镜头处理。

## 多人同框

在「后期处理 → 配音与配乐 → 多人分段」中给每个发言回合单独写一行。分镜说明中尽量明确首帧站位，例如“林夏在画面左侧，陈屿在画面右侧”。

~~~text
林夏：还记得这条街吗？
陈屿：嗯，七年了。
林夏（画外音）：门口那棵树还在。
~~~

1. 点击「生成分段配音」。优先使用角色资产中的音色，未绑定时使用本镜的预设。缺少署名时，导演根据台词和本镜角色归属台词，不能确定时按画外音处理。单镜最长 30 秒、最多 24 段，按每句实际时长顺序排列。对白超过视频长度时停止，保留原有录音。生成成功后，时间轴和音色随项目保存，字幕默认跟随分段。
2. 点击「同步口型」。本机 YuNet 检测原片首帧的人脸，结合分镜站位与造型图比对。导演自动确定说话人，无需手动确认。Codex 和 Gemini 会收到本镜首帧、可用角色造型图和文字。仅文字方式接收本镜文字、候选坐标和本机匹配依据。离线演示只用本机判断。不发送声纹、参考录音或整条视频。在线导演可能消耗额度。
3. LatentSync 从同一份增强底片分别跟踪各人的嘴部。每人的驱动音轨只保留本人的画内台词，最后统一编码。旁白、画外音和定位不明的发言者保留声音和原画。人物交叉、遮挡、首帧未入镜、相似造型、动漫侧脸和过小的脸可能无法可靠识别，跟踪失败时保留上一次成片。重叠发言需先拆开。
4. 先保存同步结果，再调用导演检查台词、分段和音轨电平。支持看图的导演还会收到抽帧联图。「分镜详情 → 导演审查」可查看分镜、成片和口型报告。抽帧和电平不能证明每个发音都对齐，底片本身的听众嘴动也会保留。

## 单人校准步骤

1. 使用本镜的对白干声。单人正脸可自动定位，侧脸、双人画面建议手动点嘴部，利用局部放大图确认唇线和嘴角。先检查原画里听众是否已有无关嘴动，模型不会主动修正其他人。
2. 默认启用「先超分、补帧，再同步口型」。从原片开始，根据减闪设置处理，再补帧和超分。已完成两项增强的干净底片会直接复用。遇到文件过大可取消勾选或缩短镜头。旧项目已保存的模型和结果保留。
3. 展开「校准时间」，起止时间以本镜开头为零点，同时留空时处理全镜。只圈定说话人在画面中可见的时间段，保留整句音频。正偏移让嘴部动作延后，负偏移提前，范围为 ±300 毫秒。例如视频是 25 fps、嘴比声音提前两帧，可填 +80 毫秒。窗口外不生成新口型。
4. 试听同步结果并和原片同屏对照。重点检查第一个音节、停顿、闭唇音和嘴部边缘。处理失败会保留上次结果。[其他工作流的校准方法](lip-sync-workflows.md)可供参考。

## MuseTalk 单人模式

1. 在「单人配音」生成本镜的「角色对白」，口型模型改选 MuseTalk。无人出镜、脸被遮挡时可以选择「旁白 / 画外音」。
2. 清晰单人正脸适合自动定位。多人同框、动漫或侧脸可选择「手动点选说话人」，在视频首帧点中嘴唇并调整宽度。首帧需能检测到目标脸。手动模式通过光流跟踪位置，只融合嘴唇周围的局部画面，跟踪丢失或目标不明确时跳过，避免误改另一张脸。
3. 点击「同步口型」。按输入画幅、帧数和时长生成 H.264 MP4，以配音替换原声。配音短于镜头时末尾补静音，超出镜头 50 毫秒以上会提示调整时长。静音期间保留原画面。对白期间能明确定位的帧不足五分之一时，任务会失败并提示更换镜头或标记说话人。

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

多人模式要求状态接口报告 `latentsync.segmented` 为真。同步时传入 `model: "latentsync"` 和按时间排序且互不重叠的 `segments` 数组，每项由开始秒数 `start`、结束秒数 `end`、归一化嘴部位置 `mouth` 组成。不同时传入顶层单人位置或时间段。旧版脚本会在执行前被拦截。

`kind` 为 `sync` 时，可传 `model` 为 `latentsync` 或 `musetalk`（旧项目默认值）。`start` 和 `end` 必须成对提供，单位为秒。可选整数 `offsetMs` 只偏移模型使用的驱动音频，输出配音不移位。状态接口在 `latentsync.ready` 和 `sync.ready` 分别报告两款模型。

`POST /api/sound` 的 `kind` 为 `sync` 时，可在请求中加入 `"mouth": {"x": 0.5, "y": 0.6, "width": 0.08}`。省略 `mouth` 时沿用自动定位。以原视频画面左上角为原点，`x` 和 `y` 分别为嘴唇中心距左边、上边的距离占画面宽、高的比例，均须大于 0 且小于 1。`width` 为嘴唇宽度占画面宽度的比例，范围为 0.01 至 0.45，左右端点均须在画面内。工作室只向 `run` 传递校验后的这三个定位数值，仍以 `mouth` 对象表示。

`status` 的最后一行标准输出为 JSON，包含 `ready` 和 `detail`。检查范围包括运行环境安装记录、推理源码和权重文件大小。完整模型哈希在安装和每次推理前验证。

`run` 从标准输入读取 UTF-8 JSON，包含 `video`、`audio` 和 `output` 三个绝对路径。工作室负责在项目 `.local/jobs/sync-<随机编号>/` 中创建独立目录，放入 `input.mp4` 或 `input.webm` 与 `speech.wav`。输出限定为同目录中尚不存在的 `output.mp4`。成功时最后一行 JSON 的 `ok` 为真，失败时为假并以非零状态退出。工作室读取成片后清理本次任务目录。
