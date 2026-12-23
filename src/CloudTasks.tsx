import { useEffect, useState } from 'react'
import { api, message } from './api.ts'
import { cloudSlot, resumable } from './cloudVideo.ts'
import type { CloudJob, CustomVideoSettings } from './customVideo.ts'
import type { Project } from './types.ts'
import type { VideoItem } from './videoPlan.ts'

export function useCloudTasks(p: Project, enabled: boolean, settings?: CustomVideoSettings) {
  const [revision, reload] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, fail] = useState('')
  const [result, setResult] = useState<{ key: string; records: Map<string, CloudJob> }>()
  const key = JSON.stringify([enabled, p.id, revision, settings?.protocol, settings?.url])
  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    const shots = p.episodes.flatMap((e) => e.shots.map((s) => ({ shotId: s.id, receipt: s.videoReceipt })))
    fail('')
    api<CloudJob[]>('video-task', { action: 'list', projectId: p.id, shots }, controller.signal)
      .then((jobs) => {
        if (!controller.signal.aborted) setResult({ key, records: new Map(jobs.map((j) => [j.shotId, j])) })
      })
      .catch((e) => {
        if (!controller.signal.aborted) fail(message(e))
      })
    return () => controller.abort()
  }, [enabled, key, p.id, p.episodes])
  const records = enabled && key === result?.key ? result.records : new Map<string, CloudJob>()
  const loading = enabled && result?.key !== key
  function refresh() {
    reload((n) => n + 1)
  }
  async function change(item: VideoItem, job: CloudJob, id?: string) {
    if (busy) return
    if (
      id === undefined &&
      !window.confirm(
        item.label + ' · 确认已在服务商后台核对该任务？解除关联不会取消远端任务。再次生成可能重复计费。',
      )
    )
      return
    setBusy(true)
    fail('')
    try {
      await api('video-task', {
        ...cloudSlot(p.id, item.shot),
        token: job.token,
        ...(id === undefined
          ? { action: 'release', confirm: true }
          : { action: 'attach', taskId: id.trim() }),
      })
      refresh()
    } catch (e) {
      fail(message(e))
    } finally {
      setBusy(false)
    }
  }
  return { records, loading, error, busy, refresh, change }
}
const stateNames = {
  pending: '待查询',
  delivered: '待重新下载',
  failed: '原任务失败',
  unknown: '提交结果未知',
  submitting: '正在提交',
}
export function CloudTasks({
  tasks,
  selected,
  ready,
}: {
  tasks: ReturnType<typeof useCloudTasks>
  selected: VideoItem[]
  ready: boolean
}) {
  const [ids, write] = useState<Record<string, string>>({})
  const { loading, busy, error, records, refresh, change } = tasks
  if (loading && !error) return <small role="status">正在检查本机任务记录…</small>
  if (!selected.length && !error) return null
  return (
    <div className="vb-cloud">
      <div className="row spread wrap">
        <b>已关联 {selected.length} 个原任务</b>
        <button type="button" className="media-connect" disabled={busy} onClick={refresh}>
          刷新任务
        </button>
      </div>
      {error && (
        <small className="warn" role="alert">
          {error}
        </small>
      )}
      {!!selected.length && (
        <small>继续查询会使用原提交内容，不应用后续修改。请使用原账号，停止等待不会取消云端任务。</small>
      )}
      <div className="vb-jobs">
        {selected.map((item) => {
          const job = records.get(item.shot.id)!
          const id = ids[job.token] || ''
          return (
            <div key={job.token}>
              <div className="row spread wrap">
                <b>
                  {item.label} · {stateNames[job.state]}
                </b>
                {job.state !== 'submitting' && (
                  <button
                    type="button"
                    className="media-connect"
                    disabled={busy}
                    onClick={() => void change(item, job)}
                  >
                    解除关联
                  </button>
                )}
              </div>
              <small>
                {job.model} · {job.resolution} · {job.seconds} 秒{job.taskId && ' · ID ' + job.taskId}
              </small>
              {!job.compatible ? (
                <small className="warn">请恢复原 API 地址和接口格式，再使用原密钥查询。</small>
              ) : job.state === 'unknown' ? (
                <>
                  <small className="warn">
                    请先在服务商后台核对记录，补录原任务 ID。直接重新生成可能重复扣费。
                  </small>
                  <div className="row wrap">
                    <input
                      aria-label="原任务 ID"
                      placeholder="填写原任务 ID"
                      maxLength={192}
                      value={id}
                      onChange={(e) => write({ ...ids, [job.token]: e.target.value })}
                    />
                    <button
                      type="button"
                      className="btn"
                      disabled={!ready || busy || !id.trim()}
                      onClick={() => void change(item, job, id)}
                    >
                      补录任务 ID
                    </button>
                  </div>
                </>
              ) : (
                !resumable(job) && (
                  <small className="warn">
                    {job.state === 'submitting'
                      ? '请稍后刷新任务。'
                      : '请核对失败原因和扣费状态，确认后可解除关联。'}
                  </small>
                )
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
