import { getGlobalDispatcher } from 'undici'

// Model APIs and local ComfyUI jobs can be silent for more than five minutes.
// Let their own deadlines cover both headers and downloads. Leave other
// requests, the configured proxy and connection establishment alone.
const dispatcher = getGlobalDispatcher().compose(
  (dispatch) => (options, handler) => dispatch({ ...options, headersTimeout: 0, bodyTimeout: 0 }, handler),
)

export function modelFetch(url: string, options: RequestInit, signal: AbortSignal) {
  signal.throwIfAborted()
  const init = { ...options, redirect: 'error' as const, signal, dispatcher }
  return fetch(url, init)
}
