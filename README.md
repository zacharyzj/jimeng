# 幕序 · 短剧工作室

在同一个本地工作区里写短剧、整理角色和场景、拆分镜头、预演和导出视频。项目可在顶部标签间切换。每个项目分别指定编剧、美术统筹和分镜导演使用的模型，独立保存对话、剧本历史和全局提示词。

> [下载 Windows x64 v0.5.0](https://github.com/zacharyzj/jimeng/releases/download/v0.5.0/MuxuStudio-0.5.0-win-x64.exe) · [可选本机组件安装工具包](https://github.com/zacharyzj/jimeng/releases/download/v0.5.0/MuxuStudio-0.5.0-local-tools.zip) · [版本说明及 SHA-256 校验文件](https://github.com/zacharyzj/jimeng/releases/tag/v0.5.0)

## Windows 桌面版

先退出旧版窗口，再双击 `MuxuStudio-0.5.0-win-x64.exe` 打开工作室。重复双击会唤回已打开的窗口。关闭窗口会同时停止内置服务。正常启动不会打开浏览器或控制台。只有主动选择 CLI 登录时，第三方登录流程可能需要浏览器或终端。

基础工作室只需一个 EXE。软件使用 Windows x64 的 .NET Framework 和 [Microsoft Edge WebView2 运行时](https://developer.microsoft.com/microsoft-edge/webview2/)。如果系统缺少 WebView2，请安装 x64 的 Evergreen Runtime。首次运行时程序会将内置组件校验并解压至 `%LOCALAPPDATA%\MuxuStudio\runtime`。工作室进程只在本机监听 14317 端口，通过本次启动的凭据限制访问。离线模式和 API Key 方式无需另装 Node.js，使用 npm 版 Codex 或 Gemini CLI 仍需安装相应 CLI 和 Node.js。

桌面版使用独立的数据目录 `%LOCALAPPDATA%\MuxuStudio\WebView2`。同一 Windows 账户更换 EXE 位置后仍可打开原有桌面项目。旧浏览器版项目保留在原浏览器中，可以在旧版「导出剧本」，再在桌面版「上传剧本」导入 Markdown。导入只包含剧本文字，图片、视频和历史记录不会随 Markdown 转移。请勿删除数据目录。EXE 不包含项目、密钥或登录信息。当前构建未使用代码签名证书。

如需在本机显卡上生成图片、视频、配音、口型或背景音乐，请按[组件安装指南](docs/local-tools.md)安装相应组件，在安装目录运行 `npm run local:link`，再启动 EXE。已在源码目录安装过组件的用户可在原目录直接登记，保留现有权重。桌面版从当前用户的 `%LOCALAPPDATA%\MuxuStudio\local-components.json` 读取明确登记的目录，移动 EXE 无需重新下载模型。只登记自己信任的目录，并保留该目录中的脚本和运行环境。

## 重新打包 Windows EXE

在 Windows x64 上安装带 npm 的官方 x64 Node.js 25.5 或更高版本，当前用 25.9.0 验证。双击 [打包Windows.cmd](./打包Windows.cmd)，或在项目根目录执行以下命令。

```powershell
npm ci
npm run package:win
```

首次打包从 NuGet 获取固定版本的 WebView2 SDK，校验 SHA-256 后缓存到 `.local/webview2`。脚本先执行类型检查和前端构建，使用 [Node.js 单文件应用](https://nodejs.org/api/single-executable-applications.html) 嵌入服务和静态资源，再用系统 .NET Framework 的 64 位 C# 编译器生成带图标和版本信息的 Windows 图形程序。

打包前请关闭同名 EXE。脚本会在临时目录中验证资源、服务访问限制、GUI 启动、项目保存、三位助手配置重启恢复、模拟 CLI 的模型和思考强度参数、退出清理。测试窗口会自动关闭。验证通过才更新 `release` 中的 EXE 和同名 `.sha256` 文件。版本号取自 `package.json`。可用 `npm run test:win` 重跑桌面验收。要使用打包版的 `--no-open` 兼容模式对内置服务运行完整浏览器测试，在 PowerShell 中执行以下命令。

```powershell
$env:MUXU_TEST_EXE = '1'
npm run test:e2e
Remove-Item Env:MUXU_TEST_EXE
```

可用 `npm run package:tools` 生成独立的本机组件安装工具包和校验文件。已安装并登记全套组件后，还可运行 `node scripts/test-desktop.mjs --verify-components`，用临时桌面配置验证 EXE 能否识别它们。桌面版「模型接入」窗口可下载第三方软件声明。

## 从源码启动

安装 Node.js 22.18 或更高版本，推荐在 Chrome 或 Edge 中使用。在 Windows 上双击 [启动幕序.cmd](./启动幕序.cmd)。首次从源码启动时，脚本会在缺少构建产物时安装依赖并构建。在控制台按 Ctrl+C 可结束本次服务。

从源码手动运行时，在仓库目录执行以下命令。

```sh
npm ci
npm run build
npm start
```

打开 [本地工作室](http://127.0.0.1:4317/)。开发时用 `npm run dev`，修改源码后重新执行 `npm run build` 更新正式版。开发和正式服务使用相同的默认端口，同时只开一个。需要更换端口时可设置 `PORT`。

## 先做一集

默认画幅是手机竖屏 9:16。点击创作框下方的比例按钮，可在竖屏（3:4、9:16）、方形（1:1）和横屏（21:9、16:9、4:3）之间切换。

1. 在「短剧工作室」选择风格和画面比例，用「生成设置」调整面向观众、1–100 集的集数、模型分工和媒体生成方式。输入故事构想，或者用「试试示例」生成可编辑的提示词，确认内容后点击「生成大纲」。
2. 在画布上直接修改标题和大纲。右侧助手提供下一步选项，默认每次写一集。将改稿意见填入「补充要求」后选择相应操作。需要全剧沿用的要求写进「项目记忆」，可以随时暂停。左侧「历史」可以预览和恢复剧本旧稿。
3. 已有完整剧本时，可从「上传剧本」进入，选择文件或粘贴文字。每集用独立一行的「第 1 集 雨夜」或「EP.01 雨夜」开头，系统会按标题分集。没有集标题的剧本按单集处理。
4. 正文全部完成后点击「分析剧本」，先检查角色造型、场景和道具的空卡片，选择立绘或三视图构图。可以自行上传、编辑资产，也可以让助手批量补图。制作资产不会自动开始分镜或视频。
5. 在「制作分镜」按集生成，点击「编辑分镜」核对镜头、人物、地点、运镜、时长和台词。明确确认后才制作单镜视频或补齐本集剩余片段。剪辑页可调整顺序、连播和导出本集，导出时保持页面可见。
6. 在「创作」里重新打开项目。在「资产与主题」跨项目检索素材、下载文件、查看风格提示词。也可在工作室的「全部风格」中上传自己的风格参考图。

## 设置三个文字 Agent

1. 点击创作框下方的「生成设置」。在「剧本编剧」「美术统筹」「分镜导演」每一行依次选择服务、模型、思考强度。三位助手可以共用一个服务，分别设置不同的模型和档位。「试试示例」、大纲和正文使用编剧设置，分析剧本使用美术统筹设置，制作分镜使用分镜导演设置。图片与视频仍单独设置。
2. 选「跟随服务默认」时，幕序沿用该服务的默认配置。选定具体模型后，可选档位随模型变化。「模型默认」表示本次请求不指定强度。固定强度和缺少档位信息的模型显示「不可调」。切换服务会清空该行模型和强度，切换模型只保留兼容的档位。
3. 工作室的分工随改随存，写入本机 `localStorage`，重启后会继续用作新项目的默认值。已有项目请在画布的「助手分工」里修改，设置随项目保存到 IndexedDB。旧项目保留原来的服务选择，初始跟随服务默认。
4. 更换账号后可在「模型接入」点「刷新状态」。幕序优先读取本机 Codex 和 Antigravity CLI 的模型目录，查询失败时使用内置列表。其他服务使用内置列表，实际可用性取决于账号、服务端和 CLI 版本。如果已存档位不再适用，界面会提醒重新选择，避免静默改用其他强度。

[Codex 配置](https://developers.openai.com/codex/config-reference/)和 [Antigravity 强度](https://antigravity.google/docs/cli/commands/effort/)只在本次调用生效。[DeepSeek API](https://api-docs.deepseek.com/guides/thinking_mode) 和 [Harness 账号模型](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/llm/llm-deepseek-account/README.zh.md)可选关闭、低、高、最高。Gemini CLI 提供低和高，使用 [Gemini API](https://ai.google.dev/gemini-api/docs/thinking) 时按模型展示更多档位。角色分工中只保存服务、模型 ID 和强度，不保存密钥和令牌。

## 分别设置图片和视频 Agent

打开「生成设置」，在下方的「图片生成」「视频生成」两行分别选择服务。选定具体的 Gemini 模型后可以调整分辨率。在「助手分工」内修改已有项目，切换服务不会更改另一行。工作室默认值与项目分别自动保存。旧项目沿用原来的「图片与视频」选项。首次使用默认离线预演，已有素材须点「重新生成」才会替换。

- 图片可使用离线示意图、Codex CLI、ComfyUI 本机、Antigravity CLI 或 [Gemini 图片 API](https://aistudio.google.com/docs/image-generation)。Antigravity 需要本地已登录的官方 CLI，启动和「刷新状态」时以空输入检查工具列表。检测到 `generate_image` 才会显示该选项。它使用 CLI 的[内置图片助手](https://antigravity.google/docs/subagents/?tab=cli)，由服务决定实际图片模型与尺寸。确认后会提交图片提示词和相关风格图、角色参考图，可能占用额度，CLI 可能自动重试。工作室会清理本次临时参考图，CLI 仍可能保留会话和产物。
- 视频可选离线动态分镜、ComfyUI 本机或 [Gemini Omni 视频 API](https://aistudio.google.com/docs/omni)。打开「制作分镜」，生成该集分镜后按镜头或按集确认生成。Gemini 视频支持 3 至 15 秒的单镜头，按横竖方向输出 16:9 或 9:16，其他画幅在导出时适配。可选 360p、720p、1080p 和 4k，后两种经放大输出。视频请求和结果会保存在 Google 服务端，幕序等文件就绪后下载。停止任务会中止本地等待，已送出的请求可能仍会计费。
- 本机 Antigravity CLI 1.6.2 的工具列表与 [Codex CLI 0.178.0 的生成格式](https://github.com/openai/codex/blob/rust-v0.178.0/codex-rs/ext/image-generation/src/artifact.rs)均未提供直接生成视频的原生能力，因此当前不作为视频服务。CLI 登录无法替代 Gemini API Key。所选服务不可用时会保留原设置并提示检查接入，不会自动切到其他账号或 API。

### Codex 图片生成

用 ChatGPT 账号登录本机 Codex CLI，在「模型接入」点「刷新状态」。检测到已登录且启用了 `image_generation` 时，「图片生成」会出现「Codex CLI（试用）」。单独使用 API Key 登录无法开启此选项。模型和尺寸由 CLI 决定。

在角色、场景或道具卡片上点「生成图片」。确认后，工作室会把提示词、风格图和至多一张同名角色参考图传给 CLI，消耗账号额度。Codex 根据参考图描述生成新图，不能保证精确还原。工作室只读取本次会话新生成的 PNG，使用后清理临时参考图。原始输出可能留在 Codex 的 `generated_images` 目录中。遇到 429 限流时请稍后重试，工作室不会改用其他服务。

### 本机 ComfyUI 图片和专用首帧

在 Windows 开发环境中运行 `npm run comfy:images`。首次安装会同时准备 ComfyUI 便携版，已有便携版会复用。图片模型约 16.6 GB，共用一份 Qwen 3 4B 文字编码器。若只需要一款，可单独执行 `node scripts/setup-comfy.mjs z-image-turbo` 或 `node scripts/setup-comfy.mjs flux-2-klein-4b`。到「模型接入」启动 ComfyUI 或刷新状态，每个模型会分别提示就绪状态和缺失文件。

在「生成设置」的「图片生成」中选择「ComfyUI 本机」，随后选模型。已有项目请在「助手分工」设置。选择保存在本机，视频和编剧分工保持独立。

| 模型 | 建议用途 | 参考图 |
| --- | --- | --- |
| [Z-Image Turbo](https://docs.comfy.org/zh/tutorials/image/z-image/z-image-turbo) INT8 | 角色初稿、场景空镜、道具 | 纯文字，使用风格描述 |
| [FLUX.2 Klein 4B](https://docs.comfy.org/tutorials/flux/flux-2-klein) FP8 | 角色变体、服饰和场景调整 | 可使用风格图和已有同名角色造型，参考图至多两张 |

在「分镜」点「编辑分镜」，选一个镜头后点「设置首帧」。可上传 PNG、JPEG 或 WebP，也可选角色和场景后点「本机合成首帧」。这一步固定使用 Klein，不会调用云端。预览后点「应用首帧」保存到这个镜头。下次用 Wan 生成该镜头时优先读取专用首帧。若已有成片，需点「重新生成」才会应用更改。可随时恢复自动选择。角色一致性、构图和画面细节仍需逐镜检查。

### 本机 ComfyUI 视频

工作室支持 [Wan 2.2 TI2V 5B](https://docs.comfy.org/tutorials/video/wan/wan2_2)。在 Windows x64 和支持 CUDA 的 NVIDIA 显卡上，可在项目目录执行一次 `npm run comfy:setup`。脚本从 [ComfyUI 官方发布页](https://github.com/Comfy-Org/ComfyUI/releases/tag/v0.49.0) 和 [Comfy-Org 模型库](https://huggingface.co/Comfy-Org/Wan-2.2) 下载约 20.2 GB，逐一校验 SHA-256。首次安装建议预留 40 GiB 空间。中断后再运行同一命令可复用已完成的分块。全部保存在项目的 `.local`，独立于系统 Python，模型不会打进 EXE。

1. 在「模型接入」点「启动本机 ComfyUI」，或在源码目录运行 `npm run comfy:start` 后点「刷新状态」。内置启动方式仅监听 `127.0.0.1:8188`，禁用自定义节点、在线服务节点和浏览器自动启动。已有服务也可通过本机 8188 或 8000 端口接入，需提供对应原生节点和三个模型文件。
2. 在「生成设置」或项目「助手分工」将「视频生成」切换到「ComfyUI 本机」，建议先选 480p。工作室支持 480p 和 720p、六种画幅，单镜 3–5 秒，输出 24 fps 无声 MP4。已有超长镜头请先编辑或拆分。
3. 在「制作分镜」中选一个镜头生成视频。有对应素材时，工作室会选一张作为首帧，缺少素材图时使用文字生成。视频渲染使用本机显卡，显存紧张时可先释放显存并选择 3 秒。批量任务会逐个处理。

首次验证可运行 `npm run comfy:test`，使用程序绘制的小球首帧生成短片 `.local/wan-smoke.mp4`。内置启动日志在 `.local/comfy.log`。首帧和生成文件可能保留在 `.local/ComfyUI_windows_portable/ComfyUI` 的 `input` 与 `output/muxu` 中，另有一份视频保存在项目里。取消时只尝试停止当前任务，旧版外部服务可能继续渲染。

### 配音、口型和背景音乐

适用于支持 CUDA 的 Windows x64 环境。本机实测平台为 RTX 4080 16 GB 和 64 GB 系统内存。安装需要网络，推理在本机完成。根据需要在项目根目录运行以下命令。安装器会准备项目内的 uv 和 Python 3.11，各模型使用独立的虚拟环境。建议一次安装一个组件，保留下载缓存方便中断后重新执行。

| 功能 | 安装 | 检查 | 安装和排错说明 |
| --- | --- | --- | --- |
| 台词与旁白 | `npm run local:speech` | `npm run local:speech -- status` | [Qwen3-TTS](docs/qwen-tts.md) |
| 口型同步 | `npm run local:sync` | `npm run local:sync -- status` | [MuseTalk 1.5](docs/musetalk.md) |
| 背景音乐 | `npm run local:music` | `npm run local:music -- status` | [ACE-Step 1.5 Turbo](docs/ace-music.md) |

全部本机组件连同 ComfyUI、模型和安装缓存建议预留 120 GiB。运行目录为 `.local/qwen-tts`、`.local/musetalk` 和 `.local/ace-music`。声音组件不依赖已启动的 ComfyUI。若遇到磁盘占用、临时文件锁或网络中断，请待其他安装结束后重跑相应命令。项目内服务会串行处理提交给它的本机任务。显存不足时，先释放其他程序使用的显存，再试做短镜头。

1. 在「分镜详情」或「剪辑」里选择目标镜头，点「配音与配乐」。安装后可点「刷新组件」重新检测。
2. 选择「角色对白」或「旁白」，核对要朗读的内容和预设音色，再生成配音。每个镜头保留一条音轨，多人对话可拆成多个镜头。配音会替代原声，长于镜头的部分在连播和导出时会被截断。
3. 有视频与对白配音后，点「同步口型」。建议使用单人、正面、面部清晰的片段。旁白模式不提供口型同步。处理后可下载结果或恢复原片。重新生成视频或配音会清除旧口型结果。
4. 填写配乐描述和 10–120 秒的音乐时长，生成本集纯音乐。调整混音音量后可从头连播并导出本集。配乐按整集时间线循环播放，最后随画面结束。单独下载镜头时不包含整集混音。

音频、专用首帧和口型结果随项目保存在 IndexedDB。服务器只在 `.local/jobs` 的随机工作目录中交换生成所需的媒体，任务结束后清理该目录。各组件不会读取其他应用的登录密钥或切换到付费 API。请使用有权处理的声音和形象。

## 模型接入

「试试示例」和「载入示例」默认使用当前编剧。如果当前编剧是离线演示，优先预选已接入的编剧。可以在「本次编剧」切换，选择只对本次示例有效。确认「生成提示词」后，仅向模型发送风格名称、风格描述、观众、集数和画幅等创作参数，不上传现有构想、图片或参考文件。已有构想会保留到你确认替换。未接入模型时可选离线示例。

默认的「离线演示」用故事模板演示逐集创作，并按剧本文字规则提取人物、场景和动作。「离线预演」生成带标识的示意图和无配音的动态分镜。离线模式不理解图片和视频语义，不能代替真实模型的自由创作。

打开工作室时自动检测本机登录。可在左下角「模型接入」查看状态，更换账号或安装 CLI 后点「刷新状态」。在工作室的「生成设置」或项目中的「助手分工」中为各环节选择模型。检测不会生成内容或消耗模型额度。真实请求会在确认后发送本次所需的剧本、项目记忆和参考素材。

| 服务 | 接入方式 | 工作范围 |
| --- | --- | --- |
| Codex | 安装 `@openai/codex`，在设置中登录或执行 `codex login` | 通过本机 CLI 写剧本、分析和分镜，支持图片参考。可通过 ChatGPT 登录试用生图 |
| Antigravity | 自动检测已登录的官方 `agy`，支持 PATH 和 Windows 默认安装目录 | 文字示例、剧本、资产分析和分镜，检测到内置图片工具后也能单独选择生图 |
| DeepSeek Harness | 优先使用 Windows 桌面版随附的 `dsh`，也支持 PATH 上的独立官方 CLI | 文字示例、剧本、资产分析和分镜，可选 Harness 账号的 `deepseek-flash` 或 `deepseek-v4-pro`，无需另填 API Key |
| Gemini | 安装 `@google/gemini-cli` 后登录，或填入 Gemini API Key | 文本支持图片和视频参考。可选用 CLI 写作，同时用 API 生成图片和视频 |
| DeepSeek | 在设置中填入 DeepSeek API Key | 文本任务和支持视觉输入的模型可用的图片参考 |

### 复用本机账号

- [Antigravity 登录状态](https://antigravity.google/docs/install/?tab=cli) 由 `agy login --status` 判断。若桌面端已经登录而 CLI 提示未登录，请在同一 Windows 用户下确认 `agy` 已授权。生成时使用[标准输入的单轮消息](https://antigravity.google/docs/cli/headless/)，只取成功结果中的正文。
- [DeepSeek Harness 无界面模式](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/bundle/headless/README.zh.md#credentials) 默认关闭桌面凭据。幕序为每次调用传入临时 `--patch`，通过官方账号服务 `getState()` 检测本地登录。账号路由与 DeepSeek API 独立，不会自动切换计费方式。若只在 Harness 配置了 API Key，请使用「DeepSeek」单独配置 API。检测到本地登录不代表远端授权、网络或余额一定可用。
- 幕序不读取或复制这两个客户端的令牌，不自动发起登录，不修改常用模型设置。两者用于文字助手时只发送文字。Antigravity 图片生成单独确认。生成使用临时工作目录和工具限制，已提交的任务可能消耗对应账号额度。若检测超时，设置会显示「登录待验证」，可刷新或确认后尝试生成。
- 打包默认使用隔离测试环境。在两项 CLI 都已登录的机器上，可以额外运行 `npm run test:win -- --verify-cli` 验证 EXE 的自动识别。该检查只读取窗口中的两个连接状态，使用独立测试项目目录，不提交真实生成任务。

「模型接入」页点「保存设置」后，自定义模型 ID 和 Gemini CLI 偏好保存在本机，重启时恢复。手动输入的 API 密钥只存在本地服务进程内，退出后清空。也可在启动前配置环境变量。不要把真实密钥写入仓库。

| 用途 | 可选环境变量 |
| --- | --- |
| 服务密钥 | `GEMINI_API_KEY`、`DEEPSEEK_API_KEY` |
| 文本模型 | `CODEX_MODEL`、`GEMINI_MODEL`、`DEEPSEEK_MODEL` |
| 图片和视频 | `GEMINI_IMAGE_MODEL`、`GEMINI_VIDEO_MODEL` |

## 文件和保存

- 剧本支持 TXT、Markdown、DOCX、可选中文字的 PDF，单文件最多 20 MB，剧本最多 100 万字。扫描件请先识别成文字。实际可生成的篇幅还受模型上下文和输出长度限制。
- 新建剧本可附最多 6 个参考文件，支持上述文字格式以及 PNG、JPEG、WebP、MP4、WebM、MOV，编码后总量不超过 30 MB。视频参考请选择 Gemini 编剧。
- 项目、版本、图片和视频保存在 IndexedDB。桌面版有自己的存储空间。源码浏览器版的存储由浏览器配置和访问地址决定。清理应用或网站数据会移除项目，请及时导出剧本、原图和视频。
- 可用「导出剧本」生成 Markdown，重新导入可继续写未完成的集。恢复历史只更新剧本文字，已有资产和分镜会保留。遇到另一个窗口抢先保存，使用「另存为副本」保留本窗口的进度。

## 验证

```sh
npm test
npm run build
npm run test:e2e
```

只测开发版可在 PowerShell 设置 `$env:MUXU_TEST_SOURCE = '1'`，运行 `npm run test:e2e`，直接使用源码并跳过构建。

浏览器测试优先使用本机 Chrome 或 Edge，也可用 `CHROME_PATH` 指定浏览器，或执行 `npx playwright install chromium` 安装测试浏览器。测试使用独立端口和浏览器上下文，对真实模型请求使用模拟响应，不会制作付费内容。
