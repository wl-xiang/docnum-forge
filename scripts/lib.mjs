import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import net from 'node:net'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const WEB_DIR = path.join(ROOT, 'web')
export const DIST_DIR = path.join(ROOT, 'dist')
export const BIN_DIR = path.join(ROOT, 'bin')
export const ARTIFACTS_DIR = path.join(ROOT, 'artifacts')
export const NODE_BIN = process.execPath

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

export function run(command, args, opts = {}) {
  const { cwd = ROOT, env = process.env, logFile = null, timeoutMs = 0, quiet = false } = opts
  if (logFile) ensureDir(path.dirname(logFile))
  return new Promise((resolve) => {
    let settled = false
    const finish = (r) => {
      if (settled) return
      settled = true
      resolve(r)
    }
    const child = spawn(command, args, {
      cwd,
      env,
      shell: false,
      windowsHide: true,
      stdio: ['inherit', 'pipe', 'pipe'],
    })
    let output = ''
    const appendLog = (s) => {
      output += s
      if (logFile) fs.appendFileSync(logFile, s, 'utf8')
    }
    child.stdout.on('data', (d) => {
      const s = d.toString('utf8')
      if (!quiet) process.stdout.write(s)
      appendLog(s)
    })
    child.stderr.on('data', (d) => {
      const s = d.toString('utf8')
      if (!quiet) process.stderr.write(s)
      appendLog(s)
    })
    let timer = null
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        try {
          child.kill('SIGKILL')
        } catch {
          // ignore
        }
      }, timeoutMs)
    }
    child.on('close', (code, signal) => {
      if (timer) clearTimeout(timer)
      finish({ code: code == null ? 1 : code, signal, output })
    })
    child.on('error', (err) => {
      if (timer) clearTimeout(timer)
      finish({ code: 127, signal: null, output: output + '\nspawn error: ' + err.message })
    })
  })
}

export function runSyncCapture(command, args, opts = {}) {
  const r = spawnSync(command, args, {
    cwd: opts.cwd || ROOT,
    env: opts.env || process.env,
    shell: false,
    encoding: 'utf8',
    timeout: opts.timeoutMs || 15000,
    windowsHide: true,
  })
  return {
    code: typeof r.status === 'number' ? r.status : -1,
    stdout: (r.stdout || '').trim(),
    stderr: (r.stderr || '').trim(),
  }
}

export function detectCCompiler() {
  for (const cc of ['cc', 'gcc', 'clang']) {
    const r = runSyncCapture(cc, ['--version'], { timeoutMs: 5000 })
    if (r.code === 0 && /(gcc|clang|llvm|free software foundation|mingw)/i.test(r.stdout + '\n' + r.stderr)) {
      return cc
    }
  }
  return null
}

/** 解析 go.mod 里声明的最低 go 版本，例如 "1.27.5" -> [1, 27, 5]。 */
function requiredGoVersion() {
  try {
    const text = fs.readFileSync(path.join(ROOT, 'go.mod'), 'utf8')
    const m = text.match(/^go\s+(\d+(?:\.\d+){0,2})/m)
    if (!m) return null
    return m[1].split('.').map((n) => Number(n))
  } catch (e) {
    return null
  }
}

function parseGoVersion(text) {
  const m = String(text || '').match(/go(\d+(?:\.\d+){0,2})/)
  if (!m) return null
  return m[1].split('.').map((n) => Number(n))
}

/** 比较两个 go 版本号，返回 >= 0 表示 a 不低于 b。 */
function compareGoVersion(a, b) {
  for (let i = 0; i < 3; i++) {
    const x = a[i] || 0
    const y = b[i] || 0
    if (x !== y) return x - y
  }
  return 0
}

/**
 * 解析可用的 go 可执行文件。
 * go.mod 声明的最低版本可能高于系统自带版本（系统 go1.20 而 go.mod 要求 1.27.5 时
 * 会直接报 "invalid go version"）。按候选顺序挑选第一个版本达标的工具链：
 * 1) GO_BIN 环境变量显式指定
 * 2) ~/.local/go<所需版本>/bin/go（本地安装的稳定路径）
 * 3) PATH 中的 go
 * 全部不达标时回退到第一个存在的候选，让 go 自己报错。
 */
export function resolveGoBin() {
  const exe = process.platform === 'win32' ? 'go.exe' : 'go'
  const required = requiredGoVersion()
  const candidates = [
    process.env.GO_BIN,
    required ? path.join(os.homedir(), '.local', 'go' + required.join('.'), 'bin', exe) : null,
    path.join(os.homedir(), '.local', 'go', 'bin', exe),
    exe,
  ].filter(Boolean)

  let firstExisting = null
  for (const c of candidates) {
    if (c !== exe && !fs.existsSync(c)) continue
    if (firstExisting === null) firstExisting = c
    if (!required) return c
    const ver = parseGoVersion(runSyncCapture(c, ['version'], { timeoutMs: 10000 }).stdout)
    if (ver && compareGoVersion(ver, required) >= 0) return c
  }
  return firstExisting || exe
}

/**
 * 构造调用 go 时的环境变量。
 * 宿主可能导出 GOROOT 指向另一套 go 安装（例如系统 go1.20），会让新工具链去错误的
 * 标准库路径下找包（"package log/slog is not in std"）。这里以解析出的工具链自身
 * 的 GOROOT 覆盖，保证标准库与工具链版本一致。
 */
export function goEnvVars(baseEnv = process.env) {
  const env = { ...baseEnv }
  const probeEnv = { ...env }
  delete probeEnv.GOROOT
  const probe = runSyncCapture(resolveGoBin(), ['env', 'GOROOT'], { env: probeEnv, timeoutMs: 15000 })
  if (probe.code === 0 && probe.stdout) env.GOROOT = probe.stdout.trim()
  return env
}

export function goEnv(name) {
  const r = runSyncCapture(resolveGoBin(), ['env', name], { env: goEnvVars(), timeoutMs: 15000 })
  if (r.code !== 0 || !r.stdout) {
    throw new Error('无法执行 go env ' + name + ': ' + r.stderr)
  }
  return r.stdout.trim()
}

export function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

export function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = addr.port
      srv.close(() => resolve(port))
    })
  })
}

export async function waitForHttp(url, timeoutMs = 30000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout ? AbortSignal.timeout(2000) : undefined })
      if (res.status >= 200 && res.status < 500) return true
    } catch {
      // not ready yet
    }
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error('服务在 ' + timeoutMs + 'ms 内未就绪: ' + url)
}

export function chrome84Path() {
  const candidates = [
    process.env.CHROME84_PATH,
    path.join(process.env.LOCALAPPDATA || 'C:\\Users\\william\\AppData\\Local', 'navi-e2e', 'chromium84', 'chrome-win', 'chrome.exe'),
    'C:\\Users\\william\\AppData\\Local\\navi-e2e\\chromium84\\chrome-win\\chrome.exe',
    path.join(os.homedir(), '.cache', 'chrome84', 'chrome-linux', 'chrome'),
    '/tmp/chrome84-linux/chrome-linux/chrome',
  ].filter(Boolean)
  for (const p of candidates) {
    if (fs.existsSync(p)) return p
  }
  throw new Error(
    '未找到真实 Chrome 84 可执行文件。请设置环境变量 CHROME84_PATH 指向 Chrome 84 chrome.exe（当前检查路径：' +
      candidates.join(', ') +
      '）。绝不回退到新版 Chromium 冒充 Chrome 84 验收。'
  )
}

export function exeName() {
  return process.platform === 'win32' ? 'docnum-hub.exe' : 'docnum-hub'
}

export function killTree(child) {
  if (!child || child.exitCode !== null) return
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
    } else {
      try {
        process.kill(-child.pid, 'SIGKILL')
      } catch {
        child.kill('SIGKILL')
      }
    }
  } catch {
    // ignore
  }
}

export function listFilesRecursive(dir, extFilter) {
  const out = []
  if (!fs.existsSync(dir)) return out
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name)
    if (ent.isDirectory()) out.push(...listFilesRecursive(full, extFilter))
    else if (!extFilter || extFilter.includes(path.extname(ent.name).toLowerCase())) out.push(full)
  }
  return out
}
