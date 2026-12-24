# KEEP 多人视频人脸修复

在「分镜详情 → 后期处理 → 画面增强」选择「KEEP 人脸修复」，调节强度后点「处理本镜」。选项默认关闭，开启后默认 60%，可在 10% 至 100% 之间调节。建议先看同一镜头的原片与处理结果，尤其是眼睛、嘴部和前后遮挡。眼周采用渐变混合以保留原始眼神和眨眼。选择 60% 时，眼睛中心的修复权重最高约 33%。持续闭眼、握持错位、额外人物等问题应在首帧和动作阶段处理，KEEP 只修复局部人脸。

**许可**　[KEEP 的 S-Lab License 1.0](https://github.com/jnjaby/KEEP/blob/main/LICENSE) 限非商业用途。商业制作需事先另获授权。安装脚本单独下载模型及推理源码，应用本身不分发这些权重。未安装或未勾选时，其他后处理功能照常使用。

## 本机安装

在项目或本机组件目录运行 Windows PowerShell 命令。需要 Windows x64、Node.js 22.18+ 和支持便携版 PyTorch CUDA 的 NVIDIA 显卡。

```powershell
npm run local:keep
npm run local:keep -- status
npm run local:keep -- verify
npm run local:postprocess -- status
```

- 已安装幕序便携版 ComfyUI 时复用其 Python，无需启动 ComfyUI。没有时安装命令会先准备便携运行环境。首次安装建议为环境预留 13 GiB，另为 KEEP 下载和展开预留 1 GiB。处理视频还需临时空间，长镜头的无损中间文件可能达到数 GiB。
- `status` 检查文件与依赖。安装及 `verify` 校验 SHA-256，并在 CPU 严格加载权重与检测器。只有处理可修复人脸时才需要 CUDA。下载中断可重跑，复用校验通过的文件。已有文件校验失败时请移走对应的损坏文件再安装。
- `.local/keep/models` 存放 [KEEP 通用权重](https://github.com/jnjaby/KEEP/releases/tag/v1.0.0) 和 [YuNet 检测器](https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet)。`.local/keep/cache` 缓存固定版本的下载件，`.local/keep/site` 包含推理依赖与许可。安装器仅提取推理所需模块，使用隔离的 OpenCV、[GMFlow](https://github.com/haofeixu/gmflow) 与 [Diffusers 0.11.0](https://github.com/huggingface/diffusers/tree/v0.11.0) 注意力实现。不会改写 ComfyUI 的节点或全局 Python。
- 使用支持 KEEP 的桌面版时，首次登记本机组件目录需运行 `npm run local:link` 并重启。已登记时点击「刷新组件」。旧版 EXE 需要更新程序后才有入口。

## 首帧与后处理

1. 生成首帧、关键帧时，优先使用现有 MuseTalk 环境的 YuNet，也可使用上述安装的检测器。自动分析已选角色卡，版式明确时把脸部特写和全身造型排进同一张参考，留出其他参考位。人物卡与场景由所选生图服务按原有权限接收。检测在本机完成，无需加载 KEEP 的修复权重。缺少检测器、无法确认版式或手动指定首帧时不替换原图。
2. 视频修复按镜头执行。YuNet 检测五点位置，结合预测位置、大小及局部明暗匹配同一人，最多每帧处理八张脸。遮挡缺帧不补画，跨切点重新跟踪。模型按每人连续可见的短片段运行，相邻窗口重叠融合。修复结果只混合在五官附近，边缘羽化并匹配原光照。不会拿角色卡给整队人换脸。
3. 选择多项时按 KEEP、减闪、RIFE 补帧、Real-ESRGAN 超分顺序处理。LatentSync 自动增强也可勾选修脸。重做增强会从对应底片开始，先增强再同步的镜头需要重新同步口型。详见[后处理说明](postprocess.md)。
4. 报告按轨迹、帧数和人脸次数统计。同一人在不同帧会多次计入，遮挡或切镜可能拆成多条轨迹。检测框过小（宽不足 22 或高不足 24 像素）、大角度侧脸、出画、置信度不足或连续可见不足四帧时跳过。只开修脸且没有合格轨迹时保留原片。
5. 局部修复无法恢复原画里不存在的身份细节。远景、低头和暗面仍可能失真，近距离遮挡也可能导致轨迹中断。更适合先在首帧中保证脸部像素和照明，再以中低强度修复。若五官改变太多，可降低强度或撤销。本机显存不足时，先让生成任务结束，再单独运行后处理。

## 命令行

按[后期命令行试跑](postprocess.md#命令行试跑)准备独立目录和输入文件，在请求对象中加入 `restoreFaces = $true` 和 `faceStrength = 0.6`。可单独使用，也可与已安装的其他效果一起使用。结果中的 `faceReport` 记录 `tracks`、`frames`、`faces` 和 `skipped`。视频处理只在本机执行，单镜时长、分辨率、音轨保留方式和输出大小限制同其他后处理。
