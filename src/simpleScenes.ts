import { mediaAgent } from './media.ts'
import type { Project, Task } from './types.ts'

type SceneSettings = Pick<Project, 'simpleScenes' | 'mediaAgents' | 'media'>

export function simpleScenesEnabled(p: SceneSettings): boolean {
  return p.simpleScenes === true && mediaAgent(p, 'video').provider === 'comfyui'
}

const principles =
  '本机 Wan 简化场景。优先在原场景就地取景，一至两人同框，固定机位或缓慢小幅运镜，每镜一个主要动作，背景简洁、光线稳定。' +
  '保留核心剧情、人物关系、角色、地点、原对白和时间线，尊重用户明确要求与已确认内容。简化表现方式，不为降低难度删戏或改变事件结果。' +
  '沿用所选画风的配色、材质和时代特征，用少量有辨识度的细节交代环境，避免把风格描述中的宏大场面、复杂特效或密集人群塞进每个镜头。' +
  '群戏可用局部特写、反应镜头和画外声交代规模。例如抬轿可先拍肩膀托住轿杆，再拍在场人物的反应，脚步声延续。示例只说明拍法，不得加入原文没有的情节。'

const stages = {
  outline: '构思新情节时用原有地点的对话、关键道具和人物选择推进冲突，少转场。大纲只写故事，不写拍摄指令。',
  body: '正文及重写按事件顺序分行呈现动作，把复杂调度拆成短而可见的细节和反应，保持声画衔接。重写只改用户指定段落。',
  shots:
    '按原文顺序拆镜，3 至 5 秒一镜，遵守指定上限。仅列本镜可见角色，台词逐字保留。优先中近景、侧脸或反应特写，少用多人同步行走、复杂手部接触与大幅运镜。时间、光线与静态陈设并入同一个镜头，避免逐句拆空镜。分别拍摄关键动作和反应，不把待拆的大场面再完整写入每条描述。',
  script: '审阅或讨论时指出难拍的具体段落并建议等效拍法。只有用户明确要求改稿时才提出原文替换建议。',
  shotReview: '只提议用户要求的分镜调整。需要额外拆镜时在 reply 说明拆法，不借 edits 增删或重排镜头。',
}

// At render time the shot has already been approved. Do not leak examples
// about other characters or actions into a single-shot prompt.
export function simpleSceneRules(p: SceneSettings, stage: Task | 'script' | 'shotReview' | 'video') {
  if (!simpleScenesEnabled(p) || stage === 'analyze') return []
  if (stage === 'video')
    return [
      '本机 Wan 简化场景。以已确认分镜、视频返工词和用户本次要求为准，保留原有出镜人数、角色、动作、对白、场景、景别、运镜和时长。仅在不冲突时减少无关背景细节、保持光线稳定，突出单一主体动作，未指定机位运动时优先固定或缓慢移动。不得拆镜、改剧情或擅自增删人物。',
    ]
  return [principles, stages[stage]]
}
