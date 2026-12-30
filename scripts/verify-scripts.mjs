import fs from 'node:fs'
import path from 'node:path'
import net from 'node:net'
import { spawn, spawnSync } from 'node:child_process'
import { ROOT, BIN_DIR, ARTIFACTS_DIR, ensureDir, killTree, freePort, waitForHttp, exeName } from './lib.mjs'
import { startServer, stopServer, api } from './browser-helpers.mjs'

const report = { startedAt: new Date().toISOString(), checks: [], ok: true }
function record(name, pass, detail) {
  report.checks.push({ name, pass, detail })
  console.log((pass ? '[PASS] ' : '[FAIL] ') + name + (detail ? ' — ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : ''))
  if (!pass) report.ok = false
}

function spawnCmd(command, args, opts = {}) {
  const r = spawnSync(command, args, { cwd: ROOT, encoding: 'utf8', windowsHide: true, ...opts })
  return { code: r.status, stdout: r.stdout || '', stderr: r.stderr || '' }
}

function runNodeScript(scriptRel, args) {
  return spawnCmd(process.execPath, [path.join(ROOT, scriptRel), ...args])
}

function runPsScript(scriptRel, args, usePs7 = false) {
  const exe = usePs7 ? 'pwsh' : 'powershell.exe'
  return spawnCmd(exe, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, scriptRel), ...args])
}

function portInUse(port) {
  return new Promise((resolve) => {
    const s = net.createConnection({ host: '127.0.0.1', port }, () => { s.destroy(); resolve(true) })
    s.on('error', () => resolve(false))
  })
}

const baseDir = path.join(ARTIFACTS_DIR, 'script-verify')
ensureDir(baseDir)
const mainExe = path.join(BIN_DIR, exeName())

async function startRawInDir(dir, tag) {
  const port = await freePort()
  const logPath = path.join(dir, 'server-' + tag + '.out.log')
  const outStream = fs.createWriteStream(logPath)
  const child = spawn(path.join(dir, exeName()), ['--host', '127.0.0.1', '--port', String(port)], {
    cwd: dir,
    env: { ...process.env, CGO_ENABLED: '0', DOCNUM_EXE_DIR: dir },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  child.stdout.pipe(outStream)
  child.stderr.pipe(outStream)
  const baseUrl = 'http://127.0.0.1:' + port
  await waitForHttp(baseUrl + '/api/v1/health', 30000)
  return { baseUrl, port, dir, child, logPath }
}

async function stopRaw(inst) {
  await new Promise((resolve) => {
    if (inst.child.exitCode !== null) return resolve()
    inst.child.once('exit', () => resolve())
    killTree(inst.child)
    setTimeout(resolve, 5000)
  })
}

// ---- 1. init-admin.ps1 (test with Windows built-in Windows PowerShell 5.1 AND pwsh 7) ----
try {
  for (const variant of [{ tag: 'ps5', ps7: false }, { tag: 'ps7', ps7: true }]) {
    const dir = path.join(baseDir, 'init-' + variant.tag)
    fs.rmSync(dir, { recursive: true, force: true })
    ensureDir(dir)
    fs.copyFileSync(mainExe, path.join(dir, exeName()))
    const r1 = runPsScript('scripts/init-admin.ps1', ['-Name', 'psinit_' + variant.tag, '-Password', 'test@1234', '-DisplayName', '脚本初始化超管', '-Dir', dir], variant.ps7)
    record('init-admin.ps1 空库创建成功 (' + variant.tag + ')', r1.code === 0 && r1.stdout.includes('超级管理员创建成功'), { code: r1.code, out: (r1.stdout + r1.stderr).trim().slice(0, 240) })

    const r2 = runPsScript('scripts/init-admin.ps1', ['-Name', 'secondadmin', '-Password', 'test@1234', '-Dir', dir], variant.ps7)
    record('init-admin.ps1 非空库拒绝重复初始化 (' + variant.tag + ')', r2.code !== 0, { code: r2.code })

    const srv = await startRawInDir(dir, variant.tag)
    try {
      const lg = await fetch(srv.baseUrl + '/api/v1/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'psinit_' + variant.tag, password: 'test@1234' }) })
      const body = await lg.json()
      const hasSetupBanner = fs.readFileSync(srv.logPath, 'utf8').includes('[setup]')
      record('init-admin.ps1 创建账号可真实启动登录且不打印 setup 令牌 (' + variant.tag + ')', lg.status === 200 && !!body?.data?.token && !hasSetupBanner, { loginHttp: lg.status, hasSetupBanner })
    } finally {
      await stopRaw(srv)
    }
  }
} catch (e) {
  record('init-admin.ps1 测试异常', false, String(e))
}

// ---- 2. init-admin.mjs ----
try {
  const dir = path.join(baseDir, 'init-mjs')
  fs.rmSync(dir, { recursive: true, force: true })
  ensureDir(dir)
  fs.copyFileSync(mainExe, path.join(dir, exeName()))
  const r1 = runNodeScript('scripts/init-admin.mjs', ['--name', 'mjsadmin', '--password', 'test@1234', '--display-name', 'MJS管理员', '--dir', dir])
  const r2 = runNodeScript('scripts/init-admin.mjs', ['--name', 'otheradmin', '--password', 'test@1234', '--dir', dir])
  record('init-admin.mjs 首次成功、非空重复非零退出', r1.code === 0 && r2.code !== 0, { first: r1.code, second: r2.code })
} catch (e) {
  record('init-admin.mjs 测试异常', false, String(e))
}

// ---- 3. seed-demo.mjs & seed-demo.ps1 ----
let s1 = null
let s2 = null
try {
  s1 = await startServer({ name: 'seed-script-s1', enableSeed: true })
  await api(s1, '', 'POST', '/setup', { token: s1.setupToken, username: 'admin', displayName: '系统管理员', password: 'test@1234' })

  // A: default readonly generate (batch A)
  const ra = runNodeScript('scripts/seed-demo.mjs', ['--url', s1.baseUrl, '--user', 'admin', '--password', 'test@1234', '--workspaces', '1', '--users-per-ws', '4', '--templates-per-ws', '2', '--apps-per-tpl', '10'])
  const resJsonA = JSON.parse(fs.readFileSync(path.join(ARTIFACTS_DIR, 'seed-demo-result.json'), 'utf8'))
  const batchIdA = resJsonA.result.batchId
  record('seed-demo.mjs 默认只读冒烟生成成功（不建批次外单据）', ra.code === 0 && resJsonA.smoke.mode === 'readonly' && batchIdA > 0, { code: ra.code, batchId: batchIdA, smoke: resJsonA.smoke.summary })

  // B: purge by explicit batch id
  const rb = runNodeScript('scripts/seed-demo.mjs', ['--url', s1.baseUrl, '--user', 'admin', '--password', 'test@1234', '--purge-batch', String(batchIdA)])
  const usersAfterB = await api(s1, (await api(s1, '', 'POST', '/auth/login', { username: 'admin', password: 'test@1234' })).data.token, 'GET', '/users?pageSize=200')
  const userCountB = usersAfterB.data.items.filter((u) => u.username.startsWith('seed')).length
  record('seed-demo.mjs --purge-batch 零残留清除', rb.code === 0 && userCountB === 0, { code: rb.code, residualSeedUsers: userCountB })

  // C: ps1 wrapper with -PurgeAfterGenerate
  const rc = runPsScript('scripts/seed-demo.ps1', ['-Url', s1.baseUrl, '-User', 'admin', '-Password', 'test@1234', '-PurgeAfterGenerate', '-Smoke', 'readonly'], true)
  const resJsonC = JSON.parse(fs.readFileSync(path.join(ARTIFACTS_DIR, 'seed-demo-result.json'), 'utf8'))
  record('seed-demo.ps1 -PurgeAfterGenerate 一键生成+只读自验+清除闭环', rc.code === 0 && !!resJsonC.purged && resJsonC.purged.deletedBatch === resJsonC.result.batchId, { code: rc.code, purged: resJsonC.purged })

  // D: ps1 generate readonly + .mjs --purge-latest
  const rd1 = runPsScript('scripts/seed-demo.ps1', ['-Url', s1.baseUrl, '-User', 'admin', '-Password', 'test@1234', '-Smoke', 'readonly'], true)
  const rd2 = runNodeScript('scripts/seed-demo.mjs', ['--url', s1.baseUrl, '--user', 'admin', '--password', 'test@1234', '--purge-latest'])
  record('seed-demo.ps1 生成 + --purge-latest 清除最新批次', rd1.code === 0 && rd2.code === 0, { genCode: rd1.code, purgeCode: rd2.code })

  await stopServer(s1)
  s1 = null

  // E: separate server S2 for --smoke apply -> verify 409 guard on purge (expected)
  s2 = await startServer({ name: 'seed-script-s2', enableSeed: true })
  await api(s2, '', 'POST', '/setup', { token: s2.setupToken, username: 'admin', displayName: '系统管理员', password: 'test@1234' })
  const re = runNodeScript('scripts/seed-demo.mjs', ['--url', s2.baseUrl, '--user', 'admin', '--password', 'test@1234', '--smoke', 'apply', '--workspaces', '1', '--users-per-ws', '4', '--templates-per-ws', '2', '--apps-per-tpl', '10'])
  const resJsonE = JSON.parse(fs.readFileSync(path.join(ARTIFACTS_DIR, 'seed-demo-result.json'), 'utf8'))
  const bidE = resJsonE.result.batchId
  const rePurge = runNodeScript('scripts/seed-demo.mjs', ['--url', s2.baseUrl, '--user', 'admin', '--password', 'test@1234', '--purge-batch', String(bidE)])
  const has409Explanation = rePurge.stderr.includes('防误删真实数据') || rePurge.stdout.includes('拒绝清除')
  record('seed-demo --smoke apply 真实取号撤销成功，随后清除被 409 保护拒绝（符合设计）', re.code === 0 && rePurge.code === 4 && has409Explanation, {
    smokeExit: re.code,
    purgeExit: rePurge.code,
    evidence: (rePurge.stdout + rePurge.stderr).split('\n').filter((l) => l.includes('失败') || l.includes('保护')).slice(0, 2),
  })
} catch (e) {
  record('seed-demo 测试异常', false, String(e && e.stack ? e.stack : e))
} finally {
  if (s1) await stopServer(s1)
  if (s2) await stopServer(s2)
}

// ---- 4. dev.mjs hot-reload dev workflow (only if ports 8080 & 5173 are free) ----
try {
  const busy8080 = await portInUse(8080)
  const busy5173 = await portInUse(5173)
  if (busy8080 || busy5173) {
    record('dev.mjs 冒烟（8080/5173 被占用则跳过以免干扰现有进程）', false, { busy8080, busy5173, skipped: true })
  } else {
    const devLog = path.join(ARTIFACTS_DIR, 'dev-script-smoke.log')
    const out = fs.createWriteStream(devLog)
    const devProc = spawn(process.execPath, [path.join(ROOT, 'scripts', 'dev.mjs')], {
      cwd: ROOT,
      env: { ...process.env },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    devProc.stdout.pipe(out)
    devProc.stderr.pipe(out)
    let devDetail = {}
    try {
      await waitForHttp('http://127.0.0.1:8080/api/v1/health', 60000)
      await waitForHttp('http://127.0.0.1:5173/', 30000)
      const viteHtml = await (await fetch('http://127.0.0.1:5173/')).text()
      const proxyHealth = await fetch('http://127.0.0.1:5173/api/v1/health')
      const proxyBody = await proxyHealth.json().catch(() => null)
      devDetail = {
        viteServesReactEntry: viteHtml.includes('/src/main.tsx') || viteHtml.includes('id="root"'),
        proxyStatus: proxyHealth.status,
        proxyBody,
      }
      record('dev.mjs 启动后端 8080 与 Vite 5173 及 /api 代理转发正常', devDetail.viteServesReactEntry && proxyHealth.status === 200, devDetail)
    } finally {
      await new Promise((resolve) => {
        if (devProc.exitCode !== null) return resolve()
        devProc.once('exit', () => resolve())
        killTree(devProc)
        setTimeout(resolve, 8000)
      })
      await new Promise((r) => setTimeout(r, 1500))
    }
    const still8080 = await portInUse(8080)
    const still5173 = await portInUse(5173)
    record('dev.mjs 退出后 8080/5173 端口与子进程完全释放（无孤儿进程）', !still8080 && !still5173, { still8080, still5173 })
  }
} catch (e) {
  record('dev.mjs 测试异常', false, String(e))
}

report.finishedAt = new Date().toISOString()
fs.writeFileSync(path.join(ARTIFACTS_DIR, 'scripts-verify-report.json'), JSON.stringify(report, null, 2), 'utf8')
console.log('\n[scripts-verify] overall ok =', report.ok)
process.exit(report.ok ? 0 : 1)
