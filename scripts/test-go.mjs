import fs from 'node:fs'
import path from 'node:path'
import { ARTIFACTS_DIR, ROOT, detectCCompiler, ensureDir, goEnvVars, resolveGoBin, run } from './lib.mjs'

const goBin = resolveGoBin()

const forceRace = process.argv.includes('--force-race')
const cc = detectCCompiler()
const logPath = path.join(ARTIFACTS_DIR, 'test-go.log')
ensureDir(ARTIFACTS_DIR)
fs.writeFileSync(logPath, '=== docnum-forge Go test run ' + new Date().toISOString() + ' ===\n', 'utf8')

let code = 0

if (cc) {
  console.log('[test-go] 检测到 C 编译器 ' + cc + '：执行 CGO_ENABLED=1 go test ./... -race -count=1')
  const r = await run(goBin, ['test', './...', '-race', '-count=1'], {
    cwd: ROOT,
    env: { ...goEnvVars(), CGO_ENABLED: '1' },
    logFile: logPath,
  })
  code = r.code
} else {
  const banner =
    '[test-go] 本机未检测到 C 编译器（cc/gcc/clang），无法开启 Go race detector。\n' +
    '[test-go] 如实披露：本次跳过 -race 插桩（非“race 通过”），执行 CGO_ENABLED=0 全量功能/并发/崩溃恢复测试。\n'
  console.log(banner)
  fs.appendFileSync(logPath, banner + '\n', 'utf8')
  if (forceRace) {
    console.error('[test-go] --force-race 指定但未找到 C 编译器，退出。')
    process.exit(2)
  }
  const env = { ...goEnvVars(), CGO_ENABLED: '0' }
  const r1 = await run(goBin, ['test', './...', '-count=1'], { cwd: ROOT, env, logFile: logPath })
  if (r1.code !== 0) {
    code = r1.code
  } else {
    // Run named T1–T10 concurrency & fault-injection suite verbosely so timings & evidence land in the log.
    const r2 = await run(
      goBin,
      ['test', './internal/service', '-run', '^TestT[0-9]+_', '-v', '-count=1'],
      { cwd: ROOT, env, logFile: logPath, timeoutMs: 180000 }
    )
    code = r2.code
  }
}

fs.appendFileSync(logPath, '\n=== finished with exit code ' + code + ' at ' + new Date().toISOString() + ' ===\n', 'utf8')
if (code !== 0) {
  console.error('[test-go] 测试失败，详见 artifacts/test-go.log')
  process.exit(code)
}
console.log('[test-go] 全部通过，日志已保存至 artifacts/test-go.log')
