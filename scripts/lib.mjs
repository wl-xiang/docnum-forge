import fs from 'node:fs'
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

export function goEnv(name) {
  const r = runSyncCapture('go', ['env', name], { timeoutMs: 15000 })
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
