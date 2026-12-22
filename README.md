# 幕序 · 短剧工作室

在同一个本地工作区里写短剧、整理角色和场景、拆分镜头、预演和导出视频。项目可在顶部标签间切换。每个项目分别指定编剧、美术统筹和分镜导演使用的模型，独立保存对话、剧本历史和全局提示词。

## Windows 桌面版

先退出旧版窗口，再双击 [MuxuStudio-0.3.0-win-x64.exe](./release/MuxuStudio-0.3.0-win-x64.exe) 打开工作室。重复双击会唤回已打开的窗口。关闭窗口会同时停止内置服务。正常启动不会打开浏览器或控制台。只有主动选择 CLI 登录时，第三方登录流程可能需要浏览器或终端。

分发时只需复制这一个 EXE。软件使用 Windows x64 的 .NET Framework 和 [Microsoft Edge WebView2 运行时](https://developer.microsoft.com/microsoft-edge/webview2/)。如果系统缺少 WebView2，请安装 x64 的 Evergreen Runtime。首次运行时程序会将内置组件校验并解压至 `%LOCALAPPDATA%\MuxuStudio\runtime`。工作室进程只在本机监听 14317 端口，通过本次启动的凭据限制访问。离线模式和 API Key 方式无需另装 Node.js，使用 npm 版 Codex 或 Gemini CLI 仍需安装相应 CLI 和 Node.js。

桌面版使用独立的数据目录 `%LOCALAPPDATA%\MuxuStudio\WebView2`。同一 Windows 账户更换 EXE 位置后仍可打开原有桌面项目。旧浏览器版项目保留在原浏览器中，可以在旧版「导出剧本」，再在桌面版「上传剧本」导入 Markdown。导入只包含剧本文字，图片、视频和历史记录不会随 Markdown 转移。请勿删除数据目录。EXE 不包含项目、密钥或登录信息。当前构建未使用代码签名证书。

## 重新打包 Windows EXE

在 Windows x64 上安装带 npm 的官方 x64 Node.js 25.5 或更高版本，当前用 25.9.0 验证。双击 [打包Windows.cmd](./打包Windows.cmd)，或在项目根目录执行以下命令。

```powershell
npm ci
npm run package:win
```

首次打包从 NuGet 获取固定版本的 WebView2 SDK，校验 SHA-256 后缓存到 `.local/webview2`。脚本先执行类型检查和前端构建，使用 [Node.js 单文件应用](https://nodejs.org/api/single-executable-applications.html) 嵌入服务和静态资源，再用系统 .NET Framework 的 64 位 C# 编译器生成带图标和版本信息的 Windows 图形程序。

打包前请关闭同名 EXE。脚本会在临时目录中验证资源、服务访问限制、GUI 启动、项目保存、重新打开和退出清理。测试窗口会自动关闭。验证通过才更新 `release` 中的 EXE 和同名 `.sha256` 文件。版本号取自 `package.json`。可用 `npm run test:win` 重跑桌面验收。要使用打包版的 `--no-open` 兼容模式对内置服务运行完整浏览器测试，在 PowerShell 中执行以下命令。

```powershell
$env:MUXU_TEST_EXE = '1'
npm run test:e2e
Remove-Item Env:MUXU_TEST_EXE
```

桌面版「模型接入」窗口可下载第三方软件声明。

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

## 模型接入

「试试示例」和「载入示例」默认使用当前编剧。如果当前编剧是离线演示，优先预选已接入的编剧。可以在「本次编剧」切换，选择只对本次示例有效。确认「生成提示词」后，仅向模型发送风格名称、风格描述、观众、集数和画幅等创作参数，不上传现有构想、图片或参考文件。已有构想会保留到你确认替换。未接入模型时可选离线示例。

默认的「离线演示」用故事模板演示逐集创作，并按剧本文字规则提取人物、场景和动作。「离线预演」生成带标识的示意图和无配音的动态分镜。离线模式不理解图片和视频语义，不能代替真实模型的自由创作。

打开工作室时自动检测本机登录。可在左下角「模型接入」查看状态，更换账号或安装 CLI 后点「刷新状态」。在工作室的「生成设置」或项目中的「助手分工」中为各环节选择模型。检测不会生成内容或消耗模型额度。真实请求会在确认后发送本次所需的剧本、项目记忆和参考素材。

| 服务 | 接入方式 | 工作范围 |
| --- | --- | --- |
| Codex | 安装 `@openai/codex`，在设置中登录或执行 `codex login` | 通过本机 CLI 写剧本、分析和分镜，支持图片参考 |
| Antigravity | 自动检测已登录的官方 `agy`，支持 PATH 和 Windows 默认安装目录 | 文字示例、剧本、资产分析与分镜，使用 CLI 的账号模型 |
| DeepSeek Harness | 优先使用 Windows 桌面版随附的 `dsh`，也支持 PATH 上的独立官方 CLI | 同上，使用 Harness 账号的 `deepseek-flash`，无需另填 API Key |
| Gemini | 安装 `@google/gemini-cli` 后登录，或填入 Gemini API Key | 文本支持图片和视频参考。可选用 CLI 写作，同时用 API 生成图片和视频 |
| DeepSeek | 在设置中填入 DeepSeek API Key | 文本任务和支持视觉输入的模型可用的图片参考 |

### 复用本机账号

- [Antigravity 登录状态](https://antigravity.google/docs/install/?tab=cli) 由 `agy login --status` 判断。若桌面端已经登录而 CLI 提示未登录，请在同一 Windows 用户下确认 `agy` 已授权。生成时使用[标准输入的单轮消息](https://antigravity.google/docs/cli/headless/)，只取成功结果中的正文。
- [DeepSeek Harness 无界面模式](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/bundle/headless/README.zh.md#credentials) 默认关闭桌面凭据。幕序为每次调用传入临时 `--patch`，通过官方账号服务 `getState()` 检测本地登录。账号路由与 DeepSeek API 独立，不会自动切换计费方式。若只在 Harness 配置了 API Key，请使用「DeepSeek」单独配置 API。检测到本地登录不代表远端授权、网络或余额一定可用。
- 幕序不读取或复制这两个客户端的令牌，不自动发起登录，不修改常用模型设置。两项接入只发送文字，图片与视频留在项目中。生成使用临时工作目录和工具限制，已提交的任务可能消耗对应账号额度。若检测超时，设置会显示「登录待验证」，可刷新或确认后尝试生成。
- 打包默认使用隔离测试环境。在两项 CLI 都已登录的机器上，可以额外运行 `npm run test:win -- --verify-cli` 验证 EXE 的自动识别。该检查只读取窗口中的两个连接状态，使用独立测试项目目录，不提交真实生成任务。

图像和成片需在「图片与视频」选择 Gemini API。视频按横竖方向以 16:9 或 9:16 生成，每镜 3–15 秒，其他比例在导出时适配。为支持大视频下载，生成请求和结果会保存在 Google 服务端。详见 [Gemini 视频生成与托管](https://aistudio.google.com/docs/omni#retrieving-videos-with-an-uri)。停止任务会中止本地等待，已送出的请求可能仍会计费。

设置页输入的密钥与模型 ID 只存在本地服务进程内，重启后清空。也可在启动前配置环境变量。不要把真实密钥写入仓库。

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

浏览器测试优先使用本机 Chrome 或 Edge，也可用 `CHROME_PATH` 指定浏览器，或执行 `npx playwright install chromium` 安装测试浏览器。测试使用独立端口和浏览器上下文，对真实模型请求使用模拟响应，不会制作付费内容。
