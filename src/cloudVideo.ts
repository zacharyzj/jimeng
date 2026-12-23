import { api, message } from './api.ts'
import type { CloudJob, CloudPoll, CustomVideoSettings } from './customVideo.ts'
import { videoTimeout } from './timeouts.ts'
import type { Project, Shot } from './types.ts'

export function cloudSlot(projectId: string, shot: Shot) {
  return { projectId, shotId: shot.id, receipt: shot.videoReceipt }
}

export function resumable(job: CloudJob) {
  return job.compatible && !!job.taskId && (job.state === 'pending' || job.state === 'delivered')
}

function waitUntil(next: number, signal: AbortSignal) {
  signal.throwIfAborted()
  return new Promise<void>((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer)
      reject(signal.reason)
    }
    const timer = setTimeout(
      () => {
        signal.removeEventListener('abort', stop)
        resolve()
      },
      Math.min(60_000, Math.max(0, next - Date.now())),
    )
    signal.addEventListener('abort', stop, { once: true })
  })
}

// Resuming and creating a task are mutually exclusive. A lost response must
// return the user to the local journal, never fall through to another POST.
export async function renderCloudVideo(
  p: Project,
  shot: Shot,
  settings: CustomVideoSettings,
  parent: AbortSignal,
  request: { job: CloudJob } | { prompt: string; frame?: string },
  onTask?: (job: CloudJob) => void,
) {
  const slot = cloudSlot(p.id, shot)
  const signal = AbortSignal.any([parent, AbortSignal.timeout(videoTimeout * 60_000)])
  try {
    signal.throwIfAborted()
    const job =
      'job' in request
        ? request.job
        : await api<CloudJob>(
            'video-task',
            {
              ...slot,
              ...request,
              action: 'submit',
              settings,
              seconds: shot.seconds,
              ratio: p.ratio,
            },
            signal,
          )
    if (!resumable(job) || job.shotId !== shot.id) throw Error('请先核对原视频任务。')
    onTask?.(job)
    let next = job.nextPoll || 0
    for (;;) {
      await waitUntil(next, signal)
      const result = await api<CloudPoll>('video-task', { ...slot, action: 'poll', token: job.token }, signal)
      if (result.state === 'completed') return { data: result.data, job }
      next = result.nextPoll || Date.now() + 3000
    }
  } catch (e) {
    parent.throwIfAborted()
    const reason = signal.aborted ? '本次视频等待已达 ' + videoTimeout + ' 分钟。' : message(e)
    throw Error(reason + ' 请重新打开视频生成窗口核对原任务。不会自动重新提交。')
  }
}
