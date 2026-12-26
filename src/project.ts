import type { Episode, Project, Provider, Role, Script, Style, Version } from './types.ts'
import { isPreview } from './videoSource.ts'
import { defaultVideoAgent } from './media.ts'

export const ratios = ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16']
export const portraits = ['单人物立绘', '特写 + 三视图', '特写 + 无头三视图']
export const episodeMinuteRange = { min: 0.5, max: 30 } as const
export const episodeMinutePresets = [0.5, 1, 2, 3, 5, 10] as const

export function validEpisodeMinutes(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= episodeMinuteRange.min &&
    value <= episodeMinuteRange.max &&
    Math.abs(value * 10 - Math.round(value * 10)) < 1e-9
  )
}

export function parseEpisodeMinutes(raw: string): number | undefined | null {
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  const value = Number(trimmed)
  return validEpisodeMinutes(value) ? +value.toFixed(1) : null
}

export function episodeTargetSeconds(minutes?: number): number | undefined {
  return validEpisodeMinutes(minutes) ? Math.round(minutes * 60) : undefined
}

export function formatEpisodeMinutes(minutes?: number): string {
  return validEpisodeMinutes(minutes) ? `${+minutes.toFixed(1)} 分钟` : ''
}
export const labels: Record<Provider, string> = {
  codex: 'Codex',
  antigravity: 'Antigravity',
  harness: 'DeepSeek Harness',
  gemini: 'Gemini',
  deepseek: 'DeepSeek',
  demo: '离线演示',
}
export const roles: Record<Role, string> = { writer: '剧本编剧', analyst: '美术统筹', director: '分镜导演' }
export const presets: Style[] = [
  ['都市写实', '自然肤色，现代城市街景，暖色逆光与浅景深，电影胶片质感，真实细腻的表演。'],
  ['古代宫廷', '朱红宫墙与鎏金纹样，华美织锦，烛光勾勒人物轮廓，端庄对称的构图。'],
  ['东方奇幻', '青绿山水，云海浮岛，空灵仙境，层叠远山、雾气与飘逸衣纹，水墨质感。'],
  ['悬疑电影', '雨夜的城市，青蓝冷调与暖橙远光，硬侧光，湿润材质，悬疑电影的克制与张力。'],
  ['日系动画', '手绘二维动画，清透赛璐璐上色，粉紫色晚霞、细腻高光与富有生活气息的细节。'],
  ['未来科幻', '写实太空科幻，深蓝与银灰主色，精密工业设计，冷峻硬光，宏大而孤独的环境。'],
  [
    '卡通雪地',
    '明亮的三维卡通动画，圆润的动物造型，绒毛、针织与毛绒道具细节。粉雪坡、覆雪松林与远处雪峰，晴蓝天空、冷蓝雪影与暖金轮廓光。低机位横向跟拍，重心转移带起雪粉，滑行轨迹和装备接触连续。',
  ],
  [
    '赛博霓虹动漫',
    '反差双画风。现实段为冷灰日系都市动画，细颗粒、阴雨玻璃、荧光灯与湿地反光，运镜克制。触发瞬间短暂停顿，异世界段切为高饱和赛璐璐动作番，电光青与洋红对撞，深紫暗部、悬浮碎片、流光拖尾和电影级景深。用相同的发型、五官和标志性配件连接两种造型，回到现实后只留一点暖光。',
  ],
].map(([name, prompt], i) => ({ name, prompt, image: '/styles/' + i + '.jpg' }))

export function emptyEpisode(): Episode {
  return { title: '', outline: '', body: '', shots: [] }
}
export const hasBody = (e: Episode) => !!e.body.trim()
export const written = (p: Project) => p.episodes.every(hasBody)
export const planned = (p: Project) => p.episodes.every((e) => !!e.outline.trim())
export function stage(p: Project) {
  if (p.episodes.some((e) => e.shots.some((s) => s.video && !isPreview(s)))) return '剪辑'
  if (p.episodes.some((e) => e.shots.some(isPreview))) return '分镜预演'
  if (p.episodes.some((e) => e.shots.length)) return '分镜'
  if (p.assets.length) return '制作资产'
  if (written(p)) return '待分析'
  return p.episodes.some(hasBody) ? '写正文' : '剧本大纲'
}
export function snapshot(p: Script, label: string): Version {
  return {
    title: p.title,
    episodes: p.episodes.map(({ title, outline, body }) => ({ title, outline, body, shots: [] })),
    time: Date.now(),
    label,
  }
}
export function record(p: Project, label: string): Project {
  const prev = p.versions[0]
  if (
    prev &&
    prev.title === p.title &&
    prev.episodes.length === p.episodes.length &&
    p.episodes.every(
      (e, i) =>
        e.title === prev.episodes[i].title &&
        e.outline === prev.episodes[i].outline &&
        e.body === prev.episodes[i].body,
    )
  )
    return p
  return { ...p, versions: [snapshot(p, label), ...p.versions] }
}
export function restore(p: Project, version: Version) {
  const current = record(p, '恢复前自动保存')
  return record(
    {
      ...current,
      title: version.title,
      episodes: version.episodes.map(({ title, outline, body }, i) => ({
        ...(current.episodes[i] ?? emptyEpisode()),
        title,
        outline,
        body,
      })),
      stale: p.assets.length > 0 || undefined,
    },
    '恢复 · ' + version.label,
  )
}
export function makeProject(
  fields: Pick<
    Project,
    'title' | 'prompt' | 'audience' | 'agents' | 'style' | 'ratio' | 'references' | 'episodes'
  > &
    Partial<Pick<Project, 'episodeMinutes' | 'audioPlan'>>,
): Project {
  const { episodeMinutes, audioPlan, ...rest } = fields
  const project: Project = {
    mediaAgents: { image: { provider: 'demo' }, video: defaultVideoAgent() },
    ...rest,
    ...(validEpisodeMinutes(episodeMinutes) ? { episodeMinutes: +episodeMinutes.toFixed(1) } : {}),
    ...(audioPlan ? { audioPlan } : {}),
    id: crypto.randomUUID(),
    updated: Date.now(),
    memory: '',
    memoryEnabled: true,
    versions: [],
    assets: [],
    portrait: portraits[1],
    shotLength: 8,
    messages: [],
  }
  return project.episodes.some((e) => e.body || e.outline || e.title) ? record(project, '导入剧本') : project
}
export function scriptText(p: Script) {
  return (
    '# ' +
    p.title +
    '\n\n' +
    p.episodes
      .map((e, i) =>
        [
          '## 第 ' + (i + 1) + ' 集 ' + e.title,
          e.outline && '### 大纲\n\n' + e.outline,
          e.body && '### 正文\n\n' + e.body,
        ]
          .filter(Boolean)
          .join('\n\n'),
      )
      .join('\n\n')
  )
}

export function download(url: string, name: string) {
  const link = document.createElement('a')
  link.href = url
  link.download = name.replace(/[\\/:*?"<>|]/g, '_')
  link.click()
}
