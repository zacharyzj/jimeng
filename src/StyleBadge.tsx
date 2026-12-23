import { presets } from './project.ts'
import type { Style } from './types.ts'

const examples = new Map([
  ['都市写实', '窗边单人近景，固定机位，人物从书页上抬起视线。'],
  ['日系动画', '黄昏教室里的单人侧脸，人物轻轻眨眼，发梢随风微动。'],
  ['卡通雪地', '一只大橘猫背着兔子背包沿缓坡滑雪，侧面跟拍，双板贴雪。'],
  ['悬疑电影', '静态室内反应特写，人物听见门响后缓慢转头。少用雨夜人群和追逐镜头。'],
])

export function StyleBadge({ theme }: { theme: Style }) {
  const example = examples.get(theme.name)
  if (!example || !presets.some((s) => s.name === theme.name && s.image === theme.image)) return null
  return (
    <span className="style-badge" aria-hidden="true" title={'Wan 2.2 5B 简单场景建议 · ' + example}>
      适配简单场景
    </span>
  )
}

export function StyleGuide() {
  return (
    <small
      className="style-guide"
      title="带三角标记的风格建议先用 Wan 2.2 5B 试拍简单场景。悬停在角标上可查看镜头示例。"
    >
      Wan 2.2 5B 简单场景推荐
    </small>
  )
}
