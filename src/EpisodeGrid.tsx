import { memo, useMemo } from 'react'
import { Clapperboard, Eye, MapPin, PanelsTopLeft, Pencil, Sparkles, UserRound } from 'lucide-react'
import type { Episode, Shot } from './types.ts'
import { shotTier } from './media.ts'
import { clipDuration } from './subtitles.ts'
import { videoStats } from './videoPlan.ts'

function episodeStats(shots: Shot[]) {
  const cast = new Set<string>()
  const scenes = new Set<string>()
  let premium = 0
  let first = 0
  let key = 0
  let duration = 0
  for (const shot of shots) {
    for (const name of shot.characters) cast.add(name)
    if (shot.scene) scenes.add(shot.scene)
    if (shotTier(shot) === 'premium') premium++
    if (shot.firstFrame) first++
    if (shot.keyFrame) key++
    duration += clipDuration(shot)
  }
  return {
    ...videoStats(shots),
    cast: cast.size,
    scenes: scenes.size,
    first,
    key,
    premium,
    seconds: +duration.toFixed(2),
  }
}

type CardProps = {
  episode: Episode
  index: number
  targetSeconds?: number
  busy: boolean
}

const EpisodeCard = memo(function EpisodeCard({ episode, index, targetSeconds, busy }: CardProps) {
  const stats = useMemo(() => episodeStats(episode.shots), [episode.shots])
  const count = episode.shots.length
  const written = !count && !!episode.body.trim()
  return (
    <article className="pr-card pr-episode">
      <div className="pr-row">
        <small>
          第 {index + 1} 集{stats.premium > 0 && <span className="tier-count">精品 {stats.premium} 镜</span>}
        </small>
        <button
          className="pr-icon pr-end"
          name="window"
          value={index}
          type="submit"
          aria-label="打开分镜窗口"
          title="打开分镜窗口"
        >
          <PanelsTopLeft />
        </button>
      </div>
      <h3>{episode.title}</h3>
      <div className="pr-row">
        <UserRound />
        角色 {stats.cast}　<MapPin />
        场景 {stats.scenes}　<Clapperboard />
        镜头 {count}
      </div>
      {count > 0 && (
        <small>
          首帧 {stats.first} / {count} · 关键帧 {stats.key} / {count}
        </small>
      )}
      <div className="pr-row">
        {count > 0 ? (
          <>
            <small>
              正式视频 {stats.finished} · 离线预演 {stats.previews} · 待生成 {stats.missing}　{stats.seconds}{' '}
              秒{targetSeconds ? ' / 目标 ' + targetSeconds + ' 秒' : ''}
            </small>
            <button className="pr-btn pr-end" type="submit" value={index}>
              {busy ? <Eye /> : <Pencil />}
              {busy ? '查看分镜' : '编辑分镜'}
            </button>
          </>
        ) : (
          <>
            <small>{written ? '待分镜' : '待完成正文'}</small>
            <button className="pr-btn pr-main pr-end" type="submit" value={index} disabled={busy || !written}>
              <Sparkles />
              生成分镜
            </button>
          </>
        )}
      </div>
    </article>
  )
})

// Keep the live editor callbacks on the grid. A progress tick or a change to
// another episode then leaves these cards and their shot statistics untouched.
export function EpisodeGrid({
  episodes,
  targetSeconds,
  busy,
  choose,
  openDesk,
}: Pick<CardProps, 'targetSeconds' | 'busy'> & {
  episodes: Episode[]
  choose: (index: number) => void
  openDesk: (index: number) => void
}) {
  const cards = useMemo(
    () =>
      episodes.map((episode, index) => (
        <EpisodeCard key={index} {...{ episode, index, targetSeconds, busy }} />
      )),
    [episodes, targetSeconds, busy],
  )
  return (
    <form
      className="pr-grid"
      onSubmit={(e) => {
        e.preventDefault()
        const button = (e.nativeEvent as SubmitEvent).submitter
        if (button instanceof HTMLButtonElement && !button.disabled) {
          const action = button.name === 'window' ? openDesk : choose
          action(Number(button.value))
        }
      }}
    >
      {cards}
    </form>
  )
}
