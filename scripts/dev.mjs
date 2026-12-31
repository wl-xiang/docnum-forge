import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import {
  BIN_DIR,
  NODE_BIN,
  ROOT,
  WEB_DIR,
  ensureDir,
  goEnv,
  goEnvVars,
  killTree,
  resolveGoBin,
  run,
} from './lib.mjs'

const goBin = resolveGoBin()

// Dev mode: Go hot reload (watches .go and migrations/*.sql, rebuilds and restarts backend on change)
// + Vite dev server on 127.0.0.1:5173 proxying /api to 127.0.0.1:8080.
const goos = goEnv('GOOS')
const runtimeDir = path.join(ROOT, '.dev-runtime')
ensureDir(runtimeDir)
ensureDir(BIN_DIR)
const binPath = path.join(BIN_DIR, goos === 'windows' ? 'docnum-hub-dev.exe' : 'docnum-hub-dev')
const backendEnv = { ...goEnvVars(), CGO_ENABLED: '0', DOCNUM_EXE_DIR: runtimeDir }

let backend = null
let building = false
let pendingRebuild = false

async function buildBackend() {
  if (building) {
    pendingRebuild = true
    return false
  }
  building = true
  console.log('[dev] 编译后端（CGO_ENABLED=0）...')
  const b = await run(goBin, ['build', '-o', binPath, '.'], { cwd: ROOT, env: backendEnv })
  building = false
  if (b.code !== 0) {
    console.error('[dev] 编译失败，修复后保存文件会自动重新编译。')
    if (pendingRebuild) {
      pendingRebuild = false
      return buildBackend()
    }
    return false
  }
  if (pendingRebuild) {
    pendingRebuild = false
    building = false
    return buildBackend()
  }
  return true
}

function startBackend() {
  killTree(backend)
  backend = spawn(binPath, ['--host', '127.0.0.1', '--port', '8080', '--enable-seed'], {
    cwd: runtimeDir,
    env: backendEnv,
    stdio: 'inherit',
    windowsHide: false,
  })
}

const ok = await buildBackend()
if (ok) startBackend()

console.log('[dev] 启动 Vite 前端 dev server (http://127.0.0.1:5173)...')
const vite = spawn(
  NODE_BIN,
  [path.join(WEB_DIR, 'node_modules', 'vite', 'bin', 'vite.js'), '--host', '127.0.0.1', '--port', '5173'],
  { cwd: WEB_DIR, stdio: 'inherit', windowsHide: false }
)

let timer = null
const watchDirs = [path.join(ROOT, 'internal'), path.join(ROOT, 'migrations')]
const triggerRebuild = (file) => {
  if (!file || !/\.(go|sql)$/i.test(file)) return
  if (timer) clearTimeout(timer)
  timer = setTimeout(async () => {
    console.log('[dev] 检测到后端代码变更 (' + file + ')，重启后端...')
    if (await buildBackend()) startBackend()
  }, 350)
}

for (const wd of watchDirs) {
  if (fs.existsSync(wd)) fs.watch(wd, { recursive: true }, (_evt, filename) => triggerRebuild(filename || ''))
}
// Watch project root non-recursively for main.go changes (atomic editor save via rename breaks single-file fs.watch).
fs.watch(ROOT, { recursive: false }, (_evt, filename) => {
  if (filename && filename.toLowerCase() === 'main.go') triggerRebuild('main.go')
})

let shuttingDown = false
const shutdown = () => {
  if (shuttingDown) return
  shuttingDown = true
  killTree(vite)
  killTree(backend)
  setTimeout(() => process.exit(0), 300).unref()
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
