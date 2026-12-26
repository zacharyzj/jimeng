import { workflowActions, type WorkflowAction, type WorkflowEffect } from '../src/automationTypes.ts'

// One catalog for tools/list, stdio admission, and the desktop bridge. The model
// never supplies local paths, model credentials, or a provider override.
const effects = ['deflicker', 'keep', 'upscale', 'interpolate', 'lipsync'] satisfies WorkflowEffect[]
const services = ['comfyui', 'h3', 'wan14', 'wan-sound'] as const
export type LocalService = (typeof services)[number]
const tiers = ['auto', 'standard', 'premium'] as const
const id = {
  type: 'string',
  minLength: 1,
  maxLength: 128,
  pattern: '^[a-zA-Z0-9_][a-zA-Z0-9_.:-]*$',
} as const
const positive = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER } as const
const text = (maxLength: number, description: string) =>
  ({ type: 'string', minLength: 1, maxLength, pattern: '\\S', description }) as const
const optionalText = (maxLength: number, description: string) =>
  ({ type: 'string', minLength: 0, maxLength, description }) as const
const fields = {
  projectId: { ...id, description: '通过 list_projects 查询的工程 ID。' },
  jobId: { ...id, description: '入队返回的任务 ID。' },
  requestId: { ...id, description: '新操作用新 ID。重试相同操作须沿用原 ID 及参数，避免重复生成。' },
  episode: { ...positive, description: '集数，从 1 开始。' },
  shot: { ...positive, description: '该集内的镜头序号，从 1 开始，需同时指定 episode。' },
  episodes: { ...positive, maximum: 30, description: '工程总集数。' },
  episodeMinutes: {
    type: 'number',
    minimum: 0.5,
    maximum: 30,
    description: '每集目标时长（分钟），支持 0.5 至 30（最多一位小数），例如 3 表示每集约 3 分钟。留空不限。',
  },
  title: text(100, '工程标题。'),
  idea: text(8000, '故事创意或剧本需求。'),
  style: text(100, '幕序内置画面风格名称。'),
  ratio: { type: 'string', enum: ['9:16', '16:9'], description: '画幅。' },
  service: {
    type: 'string',
    enum: services,
    description: '要启动的本机服务：comfyui（主 8188）、h3（MiniMax H3 独立 8191）、wan14 或 wan-sound。',
  },
  camera: text(200, '镜头景别与运镜。'),
  description: text(2000, '镜头画面描述与动作调度。'),
  dialogue: optionalText(1000, '镜头对白或旁白，传空字符串可清空。'),
  expectation: optionalText(600, '镜头验收预期或衔接要求，传空字符串可清空。'),
  seconds: { type: 'integer', minimum: 3, maximum: 15, description: '单镜时长（秒），支持 3 至 15。' },
  tier: {
    type: 'string',
    enum: tiers,
    description: '镜头模型分级：auto（按导演建议）、standard（常规）或 premium（精品）。',
  },
  beatCue: optionalText(300, '音频踩点说明，传空字符串可清空。'),
  transition: optionalText(100, '镜头转场说明，传空字符串可清空。'),
  instruction: text(4000, '仅本次任务的创作要求。'),
  autoCast: {
    type: 'boolean',
    description: '启用后为未绑定音色的角色推断并保存千问预制音色，保留已有绑定。',
  },
  overwrite: { type: 'boolean', description: '允许替换目标已有结果。仅在用户要求返工时使用。' },
  maxRetries: { type: 'integer', minimum: 0, maximum: 1, description: '镜头复核后最多额外返工次数。' },
  effects: {
    type: 'array',
    minItems: 1,
    maxItems: effects.length,
    uniqueItems: true,
    items: { type: 'string', enum: effects },
    description: '按需选择减闪、人脸修复、超分、补帧或口型同步。',
  },
  subtitles: { type: 'boolean', description: '导出时是否添加字幕。' },
} as const

type Field = keyof typeof fields
type FieldSpec = (typeof fields)[Field] | (typeof fields.overwrite & { const: true })
type Definition = { description: string; required?: Field[]; optional?: Field[]; readOnly?: boolean }
const individual: Record<string, Definition> = {
  get_studio_status: {
    description: '查看本机 ComfyUI/H3、抽帧质检及已登录文字/图片助手的实时状态，不返回密钥或本地路径。',
    readOnly: true,
  },
  start_local_service: {
    description: '启动或重启本机 ComfyUI / MiniMax H3 / Wan 服务，避免人工点击桌面端启动。',
    required: ['service'],
  },
  list_projects: { description: '列出可访问的幕序本地工程。', readOnly: true },
  get_project: {
    description: '读取工程概览，可指定集和镜头查看制作状态。',
    required: ['projectId'],
    optional: ['episode', 'shot'],
    readOnly: true,
  },
  plan_episode: {
    description: '预览制作计划，不执行生成。',
    required: ['projectId', 'episode'],
    optional: ['shot'],
    readOnly: true,
  },
  list_jobs: { description: '查询制作任务列表，可限定工程。', optional: ['projectId'], readOnly: true },
  get_job_status: { description: '查询任务进度、结果和受阻原因。', required: ['jobId'], readOnly: true },
  pause_job: { description: '请求暂停指定的制作任务。', required: ['jobId'] },
  resume_job: { description: '从已保存的进度继续指定任务。', required: ['jobId'] },
  cancel_pending_video: {
    description: '放弃指定镜头因 ComfyUI 崩溃或中断遗留的待找回本机任务；若原任务已完成则保留并提示找回。',
    required: ['projectId', 'episode', 'shot'],
  },
  create_project: {
    description: '用桌面端设置新建空白幕序工程。',
    required: ['title', 'idea', 'requestId'],
    optional: ['ratio', 'style', 'episodes', 'episodeMinutes'],
  },
  update_project: {
    description: '更新工程标题、画幅、风格或每集目标时长。',
    required: ['projectId'],
    optional: ['title', 'style', 'ratio', 'episodeMinutes'],
  },
  update_shot: {
    description: '更新指定镜头的景别运镜、画面描述、台词、预期、时长、模型分级、踩点或转场，保留已有成片并按需标记过期。',
    required: ['projectId', 'episode', 'shot'],
    optional: ['camera', 'description', 'dialogue', 'expectation', 'seconds', 'tier', 'beatCue', 'transition'],
  },
}
const jobs: Record<WorkflowAction, Definition> = {
  generate_script: { description: '撰写指定集剧本。', optional: ['instruction'] },
  generate_storyboard: { description: '由导演规划指定集的分镜和镜头等级。', optional: ['instruction'] },
  generate_assets: { description: '补齐该集涉及的角色、场景和道具资产。', optional: ['instruction'] },
  generate_voice: { description: '生成分镜配音。', optional: ['shot', 'autoCast'] },
  generate_frames: { description: '生成分镜首帧和关键帧。', optional: ['shot', 'instruction'] },
  generate_video: {
    description: '按工程的镜头分级和视频设置生成缺失的视频。',
    optional: ['shot', 'instruction', 'maxRetries'],
  },
  review_shot: { description: '审查单镜或整集视频并记录结果。', optional: ['shot'] },
  repair_shot: {
    description: '只返工指定镜头，须明确允许替换。',
    required: ['shot', 'overwrite'],
    optional: ['instruction'],
  },
  generate_audio: { description: '按分镜合成环境音和音效。', optional: ['shot', 'overwrite'] },
  postprocess: {
    description: '对指定视频执行选择的后处理。',
    required: ['effects'],
    optional: ['shot', 'overwrite'],
  },
  export_episode: { description: '另存指定集或单镜的成片。', optional: ['shot', 'subtitles'] },
  auto_direct: {
    description: '按工作流补齐制作、审查和有限返工。整集任务导出成片，指定 shot 时只做该镜，不传 subtitles。',
    optional: ['shot', 'instruction', 'maxRetries', 'effects', 'subtitles', 'autoCast'],
  },
}

function tool(name: string, { description, required = [], optional = [], readOnly = false }: Definition) {
  const properties = Object.fromEntries<FieldSpec>(
    [...required, ...optional].map((key) => [key, fields[key]]),
  )
  if (name === 'repair_shot') properties.overwrite = { ...fields.overwrite, const: true }
  return {
    name,
    description,
    inputSchema: { type: 'object', properties, required, additionalProperties: false },
    annotations: {
      readOnlyHint: readOnly,
      destructiveHint: ['repair_shot', 'generate_audio', 'postprocess', 'cancel_pending_video'].includes(name),
      openWorldHint:
        !readOnly &&
        ![
          'pause_job',
          'create_project',
          'update_project',
          'update_shot',
          'cancel_pending_video',
          'start_local_service',
          'export_episode',
        ].includes(name),
    },
  }
}

export const mcpTools = [
  ...Object.entries(individual).map(([name, def]) => tool(name, def)),
  ...workflowActions.map((name) =>
    tool(name, {
      ...jobs[name],
      description: '提交后台任务，使用 get_job_status 查进度。' + jobs[name].description,
      required: ['projectId', 'episode', 'requestId', ...(jobs[name].required ?? [])],
    }),
  ),
]

function matches(field: FieldSpec, value: unknown) {
  switch (field.type) {
    case 'string':
      if (typeof value !== 'string') return false
      if ('enum' in field) return field.enum.some((option) => value === option)
      if (value.length < field.minLength || value.length > field.maxLength || value.includes('\0'))
        return false
      return !('pattern' in field) || new RegExp(field.pattern).test(value)
    case 'integer':
      return (
        typeof value === 'number' &&
        Number.isSafeInteger(value) &&
        value >= field.minimum &&
        value <= field.maximum
      )
    case 'number':
      return (
        typeof value === 'number' &&
        Number.isFinite(value) &&
        value >= field.minimum &&
        value <= field.maximum &&
        Math.abs(value * 10 - Math.round(value * 10)) < 1e-9
      )
    case 'boolean':
      return typeof value === 'boolean' && (!('const' in field) || value === field.const)
    case 'array':
      return (
        Array.isArray(value) &&
        value.length >= field.minItems &&
        value.length <= field.maxItems &&
        new Set(value).size === value.length &&
        value.every((item) => field.items.enum.includes(item))
      )
  }
}

export function validateCall(name: string, args: unknown): Record<string, unknown> {
  const spec = mcpTools.find((t) => t.name === name)?.inputSchema
  if (!spec) throw Error('未知的幕序工具。')
  if (!args || typeof args !== 'object' || Object.getPrototypeOf(args) !== Object.prototype)
    throw Error('工具参数必须为对象。')
  for (const key of spec.required) {
    if (!Object.hasOwn(args, key)) throw Error('缺少必填参数 ' + key + '。')
  }
  for (const [key, value] of Object.entries(args)) {
    if (!Object.hasOwn(spec.properties, key)) throw Error('含有工具不支持的参数。')
    if (!matches(spec.properties[key], value)) throw Error('参数 ' + key + ' 不符合工具定义。')
  }
  const values = args as Record<string, unknown>
  if (values.shot && !values.episode) throw Error('指定 shot 时请同时指定 episode。')
  if (name === 'auto_direct' && values.shot && values.subtitles !== undefined)
    throw Error('单镜自动制作不导出整集，请省略 subtitles。')
  if (
    name === 'update_project' &&
    !['title', 'style', 'ratio', 'episodeMinutes'].some((k) => values[k] !== undefined)
  )
    throw Error('至少需要指定一个要更新的工程字段。')
  if (
    name === 'update_shot' &&
    !['camera', 'description', 'dialogue', 'expectation', 'seconds', 'tier', 'beatCue', 'transition'].some(
      (k) => values[k] !== undefined,
    )
  )
    throw Error('至少需要指定一个要更新的镜头字段。')
  return values
}
