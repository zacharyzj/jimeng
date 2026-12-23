export const textTimeoutChoices = [10, 20, 30, 45, 60]
export const defaultTextTimeout = 60
export const imageTimeout = 60
export const videoTimeout = 90
export const comfyImageTimeout = imageTimeout
export const comfyVideoTimeout = videoTimeout
export const speechTimeout = 60
export const musicTimeout = 60
export const syncTimeout = 90
export const postprocessTimeout = 90

export function isTimeout(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  if (error.name === 'TimeoutError' || /^The operation was aborted due to timeout\.?$/i.test(error.message))
    return true
  const cause = error.cause
  return (
    cause instanceof Error &&
    (cause.name === 'TimeoutError' ||
      ('code' in cause && /^UND_ERR_(?:HEADERS|BODY|CONNECT)_TIMEOUT$/.test(String(cause.code))))
  )
}
