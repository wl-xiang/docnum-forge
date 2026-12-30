import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, NetworkError } from '../api'
import { ConfirmUncertainError, submitWithIdempotency } from '../idempotency'

describe('submitWithIdempotency（15 秒超时进入确认且同 key 回放）', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('首次 15s 超时后进入确认中，用同一个 key 确认成功', async () => {
    const keysSeen: string[] = []
    const confirmingStates: number[] = []
    const key = 'draft-key-fixed-0001'

    const promise = submitWithIdempotency<string>({
      key,
      onConfirming: ({ attempt }) => confirmingStates.push(attempt),
      delayMs: () => Promise.resolve(), // deterministic zero backoff delay
      request: (k) => {
        keysSeen.push(k)
        if (keysSeen.length === 1) {
          // Never resolves before timeout -> runAttempt timer rejects with RequestTimeoutError.
          return new Promise<string>(() => {})
        }
        return Promise.resolve('湘公〔2024〕1号')
      },
    })

    await vi.advanceTimersByTimeAsync(15000)
    const result = await promise

    expect(result).toBe('湘公〔2024〕1号')
    expect(keysSeen).toEqual([key, key]) // never minted a new key
    expect(confirmingStates).toEqual([1])
  })

  it('业务错误（409 ApiError）立即原样抛出，绝不重试', async () => {
    const bizErr = new ApiError(409, '模板已归档，不可申请文号')
    let calls = 0
    let confirmCalled = false

    const promise = submitWithIdempotency({
      key: 'key-biz-1',
      onConfirming: () => {
        confirmCalled = true
      },
      request: async () => {
        calls++
        throw bizErr
      },
    })

    await expect(promise).rejects.toBe(bizErr)
    expect(calls).toBe(1)
    expect(confirmCalled).toBe(false)
  })

  it('首次网络异常也走同 key 确认', async () => {
    const seen: string[] = []
    const key = 'net-retry-key'
    const p = submitWithIdempotency<number>({
      key,
      delayMs: () => Promise.resolve(),
      request: async (k) => {
        seen.push(k)
        if (seen.length === 1) throw new NetworkError()
        return 42
      },
    })
    const val = await p
    expect(val).toBe(42)
    expect(seen).toEqual([key, key])
  })

  it('多次确认仍超时抛出 ConfirmUncertainError，携带原 key 与总尝试次数 = 1 + maxConfirm', async () => {
    const key = 'key-always-timeout'
    const seen: string[] = []

    const promise = submitWithIdempotency({
      key,
      maxConfirmAttempts: 2,
      timeoutMs: 15000,
      confirmTimeoutMs: 20000,
      delayMs: () => Promise.resolve(),
      request: (k) => {
        seen.push(k)
        return new Promise<string>(() => {}) // never resolves
      },
    })
    // Attach rejection expectation before advancing timers so no unhandled rejection.
    const assertion = expect(promise).rejects.toBeInstanceOf(ConfirmUncertainError)

    await vi.advanceTimersByTimeAsync(15000) // initial timeout -> attempt 1
    await vi.advanceTimersByTimeAsync(20000) // confirm 1 timeout -> confirm 2
    await vi.advanceTimersByTimeAsync(20000) // confirm 2 timeout -> reject ConfirmUncertainError
    await assertion

    expect(seen).toEqual([key, key, key])
    expect(seen.length).toBe(3)
  })

  it('外部 AbortSignal 取消后不重试、不进入确认', async () => {
    const ctrl = new AbortController()
    let calls = 0
    const p = submitWithIdempotency({
      key: 'abort-key',
      signal: ctrl.signal,
      request: () => {
        calls++
        return new Promise<string>(() => {})
      },
    })
    const assertion = expect(p).rejects.toMatchObject({ name: 'AbortError' })
    ctrl.abort()
    await assertion
    await vi.advanceTimersByTimeAsync(60000)
    expect(calls).toBe(1)
  })
})
