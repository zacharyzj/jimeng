import { useState } from 'react'
import { Box, Check, Clapperboard, GalleryHorizontal, Images, MapPin, UserRound, Users } from 'lucide-react'
import { Modal } from './ui.tsx'
import { inImageScope, planImages, type ImageMode, type ImageScope, type ImageUnit } from './imagePlan.ts'
import type { Project } from './types.ts'
import { imageGroups } from './productionWork.ts'
import './imageBatch.css'

export type BatchOptions = { scope: ImageScope; mode: ImageMode; extras: boolean; omitted?: string[] }
export const imageIds = (unit: ImageUnit) => [...unit.ids, ...(unit.second ?? [])]
export function scopeTitle(scope: ImageScope) {
  if (scope.kind === 'episode') return '第 ' + scope.episode + ' 集'
  return scope.kind === 'character' ? scope.name : '全剧'
}

const modes = [
  ['single', '逐张生成', '每套造型用一张完整画幅，适合定稿。', Images],
  ['pair', '两套合图', '同一角色的两套造型一起生成，自动拆成两张图。', GalleryHorizontal],
  ['sample', '每人一张', '每位还没有图的角色先做一个造型，暂不做场景和道具。', UserRound],
] as const
const scopes = [
  ['episode', '按集生成', Clapperboard],
  ['character', '按角色生成', Users],
  ['all', '全部生成', Images],
] as const
const icons = { character: UserRound, scene: MapPin, prop: Box }

type Props = {
  p: Project
  initial: BatchOptions
  index: number
  model: string
  notice: string
  ready: boolean
  instruction: string
  setup: () => void
  configureImageApi?: () => void
  close: () => void
  allowParallel: boolean
  start: (options: BatchOptions, units: ImageUnit[], preview: boolean, parallel?: boolean) => void
}

export function ImageBatch({
  p,
  initial,
  index,
  model,
  notice,
  ready,
  instruction,
  setup,
  configureImageApi,
  close,
  start,
  allowParallel,
}: Props) {
  const [parallel, setParallel] = useState(false)
  const [scope, setScope] = useState(initial.scope)
  const [mode, setMode] = useState(initial.mode)
  const [extras, setExtras] = useState(initial.extras)
  const [excluded, exclude] = useState(new Set(initial.omitted))
  const characters = p.assets.filter((a) => a.kind === 'character')
  const names = [...new Set(characters.map((a) => a.name))]
  const episode = scope.kind === 'episode' ? scope.episode : index + 1
  const name = scope.kind === 'character' ? scope.name : (characters.find((a) => !a.image)?.name ?? names[0])
  function change(next: ImageScope) {
    setScope(next)
    setMode('single')
    setExtras(true)
    exclude(new Set())
  }

  const pool = extras || scope.kind === 'character' || mode === 'sample' ? p.assets : characters
  const available = planImages(pool, scope, mode)
  const units = !excluded.size
    ? available
    : mode === 'sample'
      ? available.filter((u) => !excluded.has(u.ids[0]))
      : planImages(pool, scope, mode, excluded)
  const byId = new Map(p.assets.map((a) => [a.id, a]))
  const selected = new Set(units.flatMap(imageIds))
  const saved = pool.filter(
    (a) => inImageScope(a, scope) && a.image && (mode !== 'sample' || a.kind === 'character'),
  ).length
  const calls = units.filter((u) => !u.reuse).length
  const canSplit =
    allowParallel &&
    calls > 1 &&
    imageGroups(
      p,
      units.filter((u) => !u.reuse),
    ).length > 1
  const pairs = units.filter((u) => u.second).length
  const reused = selected.size - calls - pairs
  const tags = new Map<string, string>()
  let group = 0
  for (const u of units) {
    if (u.second) group++
    for (const id of imageIds(u)) {
      if (u.reuse) tags.set(id, '沿用原图')
      else if (id !== u.ids[0] && id !== u.second?.[0]) tags.set(id, '共用图片')
      else if (u.second) tags.set(id, '合图 ' + group)
    }
  }
  const options = { scope, mode, extras, omitted: [...excluded] }
  const first = units.find((u) => !u.reuse)
  const unavailable = calls > 0 && !ready
  const ids = available.flatMap((u) => (mode === 'sample' ? [u.ids[0]] : imageIds(u)))
  const partial = ids.some((id) => excluded.has(id))
  const missing = pool.filter((a) => !a.image && (mode !== 'sample' || a.kind === 'character'))
  const multiple = calls > 1 && first
  return (
    <Modal wide title="批量生图" close={close}>
      <div className="ib">
        <div className="ib-tabs" role="group" aria-label="生成范围">
          {scopes.map(([kind, label, Icon]) => (
            <button
              key={kind}
              aria-pressed={scope.kind === kind}
              disabled={kind === 'character' ? !names.length : kind === 'episode' && !p.episodes.length}
              onClick={() =>
                change(
                  kind === 'episode' ? { kind, episode } : kind === 'character' ? { kind, name } : { kind },
                )
              }
            >
              <Icon size={16} />
              {label}
            </button>
          ))}
        </div>
        <div className="ib-columns">
          <div className="ib-options">
            {scope.kind === 'episode' && (
              <select
                aria-label="生成集数"
                value={episode}
                onChange={(e) => {
                  setScope({ kind: 'episode', episode: Number(e.target.value) })
                  exclude(new Set())
                }}
              >
                {p.episodes.map((ep, i) => (
                  <option key={i} value={i + 1}>
                    第 {i + 1} 集 · 待配{' '}
                    {missing.filter((a) => !a.episodes?.length || a.episodes.includes(i + 1)).length} 项 ·{' '}
                    {ep.title}
                  </option>
                ))}
              </select>
            )}
            {scope.kind === 'character' && (
              <select
                aria-label="生成角色"
                value={name}
                onChange={(e) => {
                  setScope({ kind: 'character', name: e.target.value })
                  exclude(new Set())
                }}
              >
                {names.map((n) => (
                  <option key={n} value={n}>
                    {n} · 待配 {characters.filter((a) => a.name === n && !a.image).length} 项
                  </option>
                ))}
              </select>
            )}
            {scope.kind !== 'character' && (
              <label className="row">
                <input
                  type="checkbox"
                  checked={mode !== 'sample' && extras}
                  disabled={mode === 'sample'}
                  onChange={(e) => setExtras(e.target.checked)}
                />
                包含场景和道具
              </label>
            )}
            <div className="ib-modes" role="group" aria-label="造型生成方式">
              {modes.map(([value, title, info, Icon]) => (
                <button
                  key={value}
                  aria-label={title}
                  aria-pressed={mode === value}
                  onClick={() => {
                    if (mode !== value && (value === 'sample' || mode === 'sample')) exclude(new Set())
                    setMode(value)
                  }}
                >
                  <Icon size={17} />
                  <span>
                    <b>{title}</b>
                    <small>{info}</small>
                  </span>
                  {mode === value && <Check size={16} />}
                </button>
              ))}
            </div>
            {mode === 'pair' && (
              <small className="ib-caution">
                {pairs
                  ? '合图会降低单套分辨率。请核对服饰和裁切，年龄或体型变化明显时建议逐张生成。'
                  : '当前没有可配对的不同造型，仍会逐张生成。'}
              </small>
            )}
          </div>
          <div className="ib-list">
            <div className="row spread">
              <b>本次清单 · {selected.size} 项</b>
              {ids.length > 0 && (
                <button className="soft" onClick={() => exclude(partial ? new Set() : new Set(ids))}>
                  {partial ? '全部勾选' : '清空选择'}
                </button>
              )}
            </div>
            <small>
              {saved ? '跳过已有图片 ' + saved + ' 项。' : '只补缺图，不替换已有图片。'}
              {scope.kind === 'episode' && '含标记为全剧的资产。'}
            </small>
            <div className="ib-items">
              {!ids.length && (
                <p>{mode === 'sample' ? '范围内没有待定妆的角色。' : '这个范围没有待补的图片。'}</p>
              )}
              {ids.map((id) => {
                const asset = byId.get(id)!
                const Icon = icons[asset.kind]
                return (
                  <label key={id} title={asset.description}>
                    <input
                      type="checkbox"
                      checked={selected.has(id)}
                      onChange={(e) => {
                        const next = new Set(excluded)
                        if (e.target.checked) next.delete(id)
                        else next.add(id)
                        exclude(next)
                      }}
                    />
                    <Icon size={15} />
                    <span>{[asset.name, asset.variant].filter(Boolean).join(' · ')}</span>
                    {tags.has(id) && <em>{tags.get(id)}</em>}
                  </label>
                )
              })}
            </div>
            <div className="ib-total">
              <strong>预计 {calls} 次生成</strong>
              {pairs + reused > 0 && (
                <small>
                  合图 {pairs} 组 · 复用 {reused} 项 · 节省 {pairs + reused} 次
                </small>
              )}
            </div>
          </div>
        </div>
        {instruction && <small className="ib-note">本次补充要求 · {instruction}</small>}
        {canSplit && (
          <label className="row">
            <input type="checkbox" checked={parallel} onChange={(e) => setParallel(e.target.checked)} />
            并行生图 · 最多同时 2 张，同一角色按顺序制作。各组独立执行，可在任务中心分别停止。
          </label>
        )}
        <div className="ib-bottom">
          <div>
            <b>{calls ? model : '本机处理'}</b>
            {calls > 0 && (
              <small>
                {unavailable && !configureImageApi ? '图片服务暂不可用，请检查助手分工。' : notice}
                {!unavailable && configureImageApi && (
                  <button type="button" className="media-connect" onClick={configureImageApi}>
                    配置图片 API
                  </button>
                )}
              </small>
            )}
          </div>
          <div className="ib-actions">
            {unavailable ? (
              <button className="btn" onClick={configureImageApi ?? setup}>
                {configureImageApi ? '配置图片 API' : '配置图片生成'}
              </button>
            ) : (
              <>
                {multiple && (
                  <button className="btn" onClick={() => start(options, [first], true)}>
                    {first.second ? '先看一组' : '先看一张'}
                  </button>
                )}
                <button
                  className="primary"
                  disabled={!units.length}
                  onClick={() => start(options, units, false, canSplit && parallel)}
                >
                  {calls || !units.length ? '确认生成' : '确认复用'}
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </Modal>
  )
}
