const TOKEN_KEY = 'docnum.token'
const BASE = '/api/v1'

export class ApiError extends Error {
  status: number
  code: number
  traceId: string

  constructor(status: number, message: string, code?: number, traceId?: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = typeof code === 'number' ? code : status
    this.traceId = traceId || ''
  }
}

export class NetworkError extends Error {
  constructor() {
    super('网络异常，请稍后重试')
    this.name = 'NetworkError'
  }
}

export class RequestTimeoutError extends Error {
  constructor() {
    super('请求超时')
    this.name = 'RequestTimeoutError'
  }
}

export function getToken(): string {
  try {
    return localStorage.getItem(TOKEN_KEY) || ''
  } catch (e) {
    return ''
  }
}

export function setToken(token: string): void {
  try {
    if (token) {
      localStorage.setItem(TOKEN_KEY, token)
    } else {
      localStorage.removeItem(TOKEN_KEY)
    }
  } catch (e) {
    // ignore storage failures in private mode
  }
}

export function clearToken(): void {
  setToken('')
}

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    return err.message // show backend Chinese message verbatim, never wrap with "操作失败："
  }
  if (err instanceof NetworkError) {
    return '网络异常，请稍后重试'
  }
  if (err instanceof Error && err.message) {
    return err.message
  }
  return '网络异常，请稍后重试'
}

function notifyUnauthorized(path: string): void {
  clearToken()
  if (typeof window === 'undefined') return
  const isAuthPage = window.location.pathname === '/login' || window.location.pathname === '/setup'
  window.dispatchEvent(new CustomEvent('auth:unauthorized'))
  if (!isAuthPage) {
    const next = window.location.pathname + window.location.search
    window.location.assign('/login?next=' + encodeURIComponent(next))
  }
}

interface RequestOptions {
  method?: string
  body?: unknown
  formData?: FormData
  headers?: Record<string, string>
  timeoutMs?: number
  signal?: AbortSignal
  skipAuthRedirect?: boolean
  rawResponse?: boolean
}


function createLinkedController(external?: AbortSignal): { controller: AbortController; cleanup: () => void } {
  const controller = new AbortController()
  let onAbort: (() => void) | null = null
  if (external) {
    onAbort = () => controller.abort()
    if (external.aborted) {
      controller.abort()
    } else {
      external.addEventListener('abort', onAbort)
    }
  }
  return {
    controller,
    cleanup: () => {
      if (external && onAbort) {
        external.removeEventListener('abort', onAbort)
      }
    },
  }
}

export async function parseJsonSafe(res: Response): Promise<Record<string, unknown>> {
  const text = await res.text()
  if (!text) return {}
  try {
    return JSON.parse(text) as Record<string, unknown>
  } catch (e) {
    return {}
  }
}

export async function apiRequest<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const timeoutMs = typeof opts.timeoutMs === 'number' ? opts.timeoutMs : 30000
  const { controller, cleanup } = createLinkedController(opts.signal)
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)

  const headers: Record<string, string> = {}
  const token = getToken()
  if (token) {
    headers['Authorization'] = 'Bearer ' + token
  }
  if (opts.headers) {
    for (const k of Object.keys(opts.headers)) {
      headers[k] = opts.headers[k]
    }
  }

  let body: BodyInit | undefined
  if (opts.formData) {
    body = opts.formData // let browser set multipart boundary
  } else if (typeof opts.body !== 'undefined') {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(opts.body)
  }

  try {
    const res = await fetch(BASE + path, {
      method: opts.method || 'GET',
      headers,
      body,
      signal: controller.signal,
    })
    if (opts.rawResponse) {
      if (!res.ok) {
        const j = await parseJsonSafe(res)
        const msg = typeof j.message === 'string' && j.message ? j.message : '网络异常，请稍后重试'
        throw new ApiError(res.status, msg, typeof j.code === 'number' ? j.code : res.status, res.headers.get('X-Trace-Id') || undefined)
      }
      return res as unknown as T
    }
    const j = await parseJsonSafe(res)
    if (!res.ok) {
      if (res.status === 401 && !opts.skipAuthRedirect && !path.startsWith('/auth/login') && !path.startsWith('/setup')) {
        notifyUnauthorized(path)
      }
      const msg = typeof j.message === 'string' && j.message ? j.message : '请求处理失败（HTTP ' + res.status + '）'
      throw new ApiError(res.status, msg, typeof j.code === 'number' ? j.code : res.status, res.headers.get('X-Trace-Id') || undefined)
    }
    return (j.data !== undefined ? j.data : j) as T
  } catch (err) {
    if (timedOut) {
      throw new RequestTimeoutError()
    }
    if (err instanceof ApiError || err instanceof RequestTimeoutError) {
      throw err
    }
    if (err instanceof Error && err.name === 'AbortError') {
      throw err
    }
    throw new NetworkError()
  } finally {
    clearTimeout(timer)
    cleanup()
  }
}

export const api = {
  get: <T>(path: string, timeoutMs?: number) => apiRequest<T>(path, { timeoutMs }),
  post: <T>(path: string, body?: unknown, extra?: { headers?: Record<string, string>; timeoutMs?: number; signal?: AbortSignal; skipAuthRedirect?: boolean }) =>
    apiRequest<T>(path, {
      method: 'POST',
      body,
      headers: extra?.headers,
      timeoutMs: extra?.timeoutMs,
      signal: extra?.signal,
      skipAuthRedirect: extra?.skipAuthRedirect,
    }),
  put: <T>(path: string, body?: unknown) => apiRequest<T>(path, { method: 'PUT', body }),
  del: <T>(path: string) => apiRequest<T>(path, { method: 'DELETE' }),
  upload: <T>(path: string, file: File, fields?: Record<string, string>, timeoutMs = 60000) => {
    const fd = new FormData()
    fd.append('file', file)
    if (fields) {
      for (const k of Object.keys(fields)) {
        fd.append(k, fields[k])
      }
    }
    return apiRequest<T>(path, { method: 'POST', formData: fd, timeoutMs })
  },
}

export interface DownloadResult {
  fileName: string
  blobSize: number
}

function extractFilename(cd: string, fallback: string): string {
  if (!cd) return fallback
  const star = /filename\*=(?:UTF-8|utf-8)''([^;]+)/.exec(cd)
  if (star && star[1]) {
    try {
      return decodeURIComponent(star[1].trim().replace(/^"|"$/g, ''))
    } catch (e) {
      return star[1]
    }
  }
  const quoted = /filename="([^"]+)"/.exec(cd)
  if (quoted && quoted[1]) return quoted[1]
  const plain = /filename=([^;]+)/.exec(cd)
  if (plain && plain[1]) return plain[1].trim()
  return fallback
}

export async function downloadFile(path: string, fallbackName: string, timeoutMs = 120000): Promise<DownloadResult> {
  const res = await apiRequest<Response>(path, { rawResponse: true, timeoutMs })
  const blob = await res.blob()
  // Check if server returned an error JSON masquerading as 200 (defensive).
  const ct = res.headers.get('Content-Type') || ''
  if (ct.indexOf('application/json') !== -1 && blob.size < 65536) {
    const txt = await blob.text()
    try {
      const j = JSON.parse(txt) as { message?: string }
      if (j && j.message) throw new ApiError(res.status, j.message)
    } catch (e) {
      if (e instanceof ApiError) throw e
    }
  }
  const fileName = extractFilename(res.headers.get('Content-Disposition') || '', fallbackName)
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  setTimeout(() => URL.revokeObjectURL(url), 10000)
  return { fileName, blobSize: blob.size }
}

// Copy text with fallback for non-secure intranet HTTP origins where navigator.clipboard is undefined.
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch (e) {
    // fall through to execCommand fallback
  }
  try {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.setAttribute('readonly', 'readonly')
    ta.style.position = 'fixed'
    ta.style.left = '-9999px'
    ta.style.top = '0'
    document.body.appendChild(ta)
    ta.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(ta)
    return ok
  } catch (e) {
    return false
  }
}
