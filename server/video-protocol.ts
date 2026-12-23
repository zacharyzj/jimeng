import type { CustomVideoSettings } from '../src/customVideo.ts'

const arkTasks = '/contents/generations/tasks'

// Preserve the original spelling of signed URLs. The download transport
// separately checks the destination and the returned media.
function mediaUrl(value: unknown, httpsOnly = false): value is string {
  if (typeof value !== 'string' || !/^https?:\/\/[^\s\\]+$/i.test(value) || !URL.canParse(value)) return false
  const url = new URL(value)
  return (!httpsOnly || url.protocol === 'https:') && !url.username && !url.password
}

export function buildVideoRequest(
  s: CustomVideoSettings,
  prompt: string,
  ratio: string,
  seconds: number,
  frame?: string,
): { url: string; body: Record<string, unknown> } {
  if (!Number.isInteger(seconds) || seconds < 3 || seconds > 15)
    throw Error('视频镜头时长应为 3 至 15 秒的整数。')
  if (!['16:9', '9:16', '21:9', '4:3', '3:4', '1:1'].includes(ratio)) throw Error('视频画幅无效。')
  if (s.mode !== 'text' && s.mode !== 'image') throw Error('请选择文生视频或图生视频。')
  const image = s.mode === 'image'
  const common = { model: s.model, duration: Math.max(4, seconds), generate_audio: s.audio }
  if (s.protocol === 'evolink') {
    if (image && !mediaUrl(frame, true)) throw Error('图生视频需要上传后的 HTTPS 首帧地址。')
    return {
      url: s.url + '/videos/generations',
      body: {
        ...common,
        prompt,
        quality: s.resolution,
        aspect_ratio: ratio,
        ...(image ? { image_urls: [frame] } : {}),
      },
    }
  }
  if (s.protocol !== 'ark') throw Error('不支持的视频接口格式。')
  const content: Record<string, unknown>[] = [{ type: 'text', text: prompt }]
  if (image) {
    if (!frame || !/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(frame))
      throw Error('图生视频需要 PNG、JPEG 或 WebP 格式的首帧图片。')
    content.push({ type: 'image_url', image_url: { url: frame }, role: 'first_frame' })
  }
  return {
    url: s.url + arkTasks,
    body: { ...common, content, resolution: s.resolution, ratio: image ? 'adaptive' : ratio },
  }
}

function taskId(id: unknown): string {
  if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,191}$/.test(id))
    throw Error('视频任务编号无效，请在服务商后台核实任务状态。')
  return id
}

export function videoTaskUrl(s: CustomVideoSettings, id: string): string {
  if (s.protocol !== 'ark' && s.protocol !== 'evolink') throw Error('不支持的视频接口格式。')
  return s.url + (s.protocol === 'ark' ? arkTasks : '/tasks') + '/' + taskId(id)
}

export function submittedId(input: unknown): string {
  const reply = input as { error?: unknown; id?: unknown } | null
  if (reply?.error) throw Error('视频服务未确认提交，请在服务商后台核实任务状态。')
  return taskId(reply?.id)
}

type TaskState = { state: 'pending' } | { state: 'failed' } | { state: 'completed'; url: string }

export function parseVideoTask(s: CustomVideoSettings, input: unknown): TaskState {
  const reply = input as {
    status?: unknown
    error?: unknown
    results?: unknown
    content?: { video_url?: unknown }
  } | null
  const status = reply?.status
  // Failed tasks can also have an error object. A query error on its own
  // says nothing about whether the paid generation finished.
  if (status === 'failed' || status === 'cancelled' || status === 'canceled') return { state: 'failed' }
  if (!reply || reply.error) throw Error('视频任务查询异常，请核实原任务状态。')
  let url: unknown
  if (s.protocol === 'evolink' && (status === 'pending' || status === 'processing'))
    return { state: 'pending' }
  if (s.protocol === 'ark' && (status === 'queued' || status === 'running')) return { state: 'pending' }
  if (s.protocol === 'evolink' && status === 'completed')
    url = Array.isArray(reply.results) ? reply.results[0] : undefined
  else if (s.protocol === 'ark' && status === 'succeeded') url = reply.content?.video_url
  else throw Error('无法确认视频任务状态，请查看服务商后台。')
  if (!mediaUrl(url)) throw Error('视频任务已完成，但未返回可用的下载地址。')
  return { state: 'completed', url }
}
