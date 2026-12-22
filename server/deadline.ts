import { isTimeout, textTimeoutChoices } from '../src/timeouts.ts'

// Pass cancellation to the actual CLI, HTTP request or renderer. Wait for cleanup
// before releasing the queue, including when a client has closed its window.
export async function withDeadline<T>(
  parent: AbortSignal,
  minutes: number,
  task: string,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  parent.throwIfAborted()
  const timer = AbortSignal.timeout(minutes * 60_000)
  const signal = AbortSignal.any([parent, timer])
  try {
    const result = await work(signal)
    signal.throwIfAborted()
    return result
  } catch (error) {
    parent.throwIfAborted()
    if (timer.aborted) {
      const advice = task.endsWith('文字生成')
        ? minutes < Math.max(...textTimeoutChoices)
          ? '可在「模型接入」延长文本任务等待上限，或降低思考强度后重试。'
          : '已达到最长等待时间，请检查模型服务状态，或降低思考强度后重试。'
        : task.startsWith('ComfyUI') || task.startsWith('本机')
          ? '请检查本机队列和显存占用。'
          : '请检查服务端任务状态后再重试，避免重复计费。'
      throw Error(task + '等待超时（已等待 ' + minutes + ' 分钟）。' + advice)
    }
    if (isTimeout(error)) throw Error(task + '连接超时，请检查网络或服务状态后再重试。')
    throw error
  }
}
