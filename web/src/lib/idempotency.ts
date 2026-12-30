import { NetworkError, RequestTimeoutError } from './api'

export interface SubmitIdempotentOptions<T> {
  /** The ONE stable Idempotency-Key for this form draft. Never regenerated on timeout. */
  key: string
  /** Executes request with the given key and AbortSignal. */
  request: (key: string, signal: AbortSignal) => Promise<T>
  /** Timeout for the first attempt, default 15000ms (15s). */
  timeoutMs?: number
  /** Timeout per confirmation retry after unknown result, default 20000ms. */
  confirmTimeoutMs?: number
  /** Max confirmation retries with the same key, default 2. */
  maxConfirmAttempts?: number
  /** Called when entering "提交结果未知，正在确认…" state. */
  onConfirming?: (info: { attempt: number; maxAttempts: number }) => void
  /** Injectable delay between retries (tests inject immediate deferred gate, never real sleeps). */
  delayMs?: (ms: number) => Promise<void>
  /** External abort signal (e.g. unmount). Never retried on external abort. */
  signal?: AbortSignal
}

export class ConfirmUncertainError extends Error {
  readonly key: string

  constructor(key: string) {
    super('提交结果未知：网络多次未响应。请勿更换内容重复申请，可直接前往「我的申请」查看，或保留原单号重试确认。')
    this.name = 'ConfirmUncertainError'
    this.key = key
  }
}

export function isRetryableUnknownError(err: unknown): boolean {
  if (err instanceof RequestTimeoutError || err instanceof NetworkError) return true
  return err instanceof Error && err.name === 'RequestTimeoutError'
}

function runAttempt<T>(
  request: (key: string, signal: AbortSignal) => Promise<T>,
  key: string,
  timeoutMs: number,
  externalSignal?: AbortSignal
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const controller = new AbortController()
    let finished = false

    const onExternalAbort = () => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      controller.abort()
      const ab = new Error('Aborted')
      ab.name = 'AbortError'
      reject(ab)
    }

    const timer = setTimeout(() => {
      if (finished) return
      finished = true
      controller.abort()
      if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort)
      reject(new RequestTimeoutError())
    }, timeoutMs)

    if (externalSignal) {
      if (externalSignal.aborted) {
        onExternalAbort()
        return
      }
      externalSignal.addEventListener('abort', onExternalAbort)
    }

    request(key, controller.signal).then(
      (val) => {
        if (finished) return
        finished = true
        clearTimeout(timer)
        if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort)
        resolve(val)
      },
      (err) => {
        if (finished) return
        finished = true
        clearTimeout(timer)
        if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort)
        reject(err)
      }
    )
  })
}

/**
 * Submits an idempotent operation:
 * 1. Fires once with `options.key`.
 * 2. On 15s timeout / network interruption: NEVER reports "失败" and NEVER mints a new key.
 *    Instead notifies `onConfirming` and retries confirmation with the SAME `key`.
 * 3. Business errors (4xx/409 ApiError) reject immediately so UI shows backend message verbatim.
 */
export async function submitWithIdempotency<T>(options: SubmitIdempotentOptions<T>): Promise<T> {
  const timeoutMs = typeof options.timeoutMs === 'number' ? options.timeoutMs : 15000
  const confirmTimeoutMs = typeof options.confirmTimeoutMs === 'number' ? options.confirmTimeoutMs : 20000
  const maxConfirm = typeof options.maxConfirmAttempts === 'number' ? options.maxConfirmAttempts : 2
  const delay = options.delayMs || ((ms: number) => new Promise<void>((res) => setTimeout(res, ms)))

  try {
    return await runAttempt(options.request, options.key, timeoutMs, options.signal)
  } catch (err) {
    if (options.signal && options.signal.aborted) throw err
    if (!isRetryableUnknownError(err)) throw err
  }

  // Enter confirmation phase using the exact same Idempotency-Key.
  for (let attempt = 1; attempt <= maxConfirm; attempt++) {
    if (options.signal && options.signal.aborted) {
      const ab = new Error('Aborted')
      ab.name = 'AbortError'
      throw ab
    }
    if (options.onConfirming) {
      options.onConfirming({ attempt, maxAttempts: maxConfirm })
    }
    try {
      return await runAttempt(options.request, options.key, confirmTimeoutMs, options.signal)
    } catch (err) {
      if (options.signal && options.signal.aborted) throw err
      if (!isRetryableUnknownError(err)) throw err // business rejection still shows verbatim
      if (attempt < maxConfirm) {
        await delay(800)
      }
    }
  }

  throw new ConfirmUncertainError(options.key)
}
