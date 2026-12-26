import { useState } from 'react'
import { SoundPanel } from './SoundPanel.tsx'
import type { Project } from './types.ts'

type Props = {
  p: Project
  visible: boolean
  agentBusy: boolean
  update: (patch: Partial<Project>) => void
}

type Target = {
  panel: 'sound' | 'post'
  index: number
  shotId: string
  collapsed: boolean
}

// The editor's selection can change while a render is running. Bind this
// panel to the submitted episode and shot for its entire lifetime.
export function useProjectSound({ p, visible, agentBusy, update }: Props) {
  const [target, setTarget] = useState<Target>()
  function onSound(panel: Target['panel'], index: number, shotId: string) {
    setTarget({ panel, index, shotId, collapsed: false })
  }
  const episode = target && p.episodes[target.index]
  const shot = episode?.shots.find((s) => s.id === target?.shotId)
  const soundPanel = target && episode && shot && (
    <SoundPanel
      key={shot.id}
      project={p}
      initialPanel={target.panel}
      episode={episode}
      shot={shot}
      agentBusy={agentBusy}
      visible={visible && !target.collapsed}
      collapse={() => setTarget({ ...target, collapsed: true })}
      reveal={() => setTarget({ ...target, collapsed: false })}
      finish={() => setTarget((prev) => (prev?.collapsed ? undefined : prev))}
      close={() => setTarget(undefined)}
      commit={(patch) =>
        update({ episodes: p.episodes.map((e, i) => (i === target.index ? { ...e, ...patch } : e)) })
      }
    />
  )
  return { onSound, soundPanel }
}
