import fs from 'node:fs'
import path from 'node:path'
import {
  ARTIFACTS_DIR,
  BIN_DIR,
  ROOT,
  ensureDir,
  exeName,
  goEnv,
  goEnvVars,
  resolveGoBin,
  run,
  runSyncCapture,
  sha256File,
} from './lib.mjs'

// Dynamic host target detection — never cross-compile or build multi-platform matrices.
const goos = goEnv('GOOS')
const goarch = goEnv('GOARCH')
const goBin = resolveGoBin()
const goVersion = runSyncCapture(goBin, ['version']).stdout

let commit = 'dev'
const gitRes = runSyncCapture('git', ['rev-parse', '--short', 'HEAD'], { timeoutMs: 5000 })
if (gitRes.code === 0 && gitRes.stdout) commit = gitRes.stdout

const buildTime = new Date().toISOString()
const outName = goos === 'windows' ? 'docnum-hub.exe' : 'docnum-hub'
const outPath = path.join(BIN_DIR, outName)
ensureDir(BIN_DIR)
ensureDir(ARTIFACTS_DIR)

const ldflags = [
  '-s',
  '-w',
  '-X github.com/wl-xiang/docnum-forge/internal/version.Version=1.0.0',
  '-X github.com/wl-xiang/docnum-forge/internal/version.Commit=' + commit,
  '-X github.com/wl-xiang/docnum-forge/internal/version.BuildTime=' + buildTime,
].join(' ')

console.log('[build-go] 动态探测本机目标: GOOS=' + goos + ' GOARCH=' + goarch + ' (' + goVersion + ')')
console.log('[build-go] 仅编译当前机器目标（不交叉编译），CGO_ENABLED=0，go:embed 打包 dist/ ...')

const env = { ...goEnvVars(), CGO_ENABLED: '0', GOOS: goos, GOARCH: goarch }
const res = await run(goBin, ['build', '-trimpath', '-ldflags', ldflags, '-o', outPath, '.'], { cwd: ROOT, env })
if (res.code !== 0) {
  console.error('[build-go] go build 失败，退出码 ' + res.code)
  process.exit(1)
}

const stat = fs.statSync(outPath)
const sha256 = sha256File(outPath)
const info = {
  output: path.relative(ROOT, outPath),
  absolutePath: outPath,
  goos,
  goarch,
  cgoEnabled: '0',
  goVersion,
  commit,
  buildTime,
  sizeBytes: stat.size,
  sizeMB: Number((stat.size / (1024 * 1024)).toFixed(2)),
  sha256,
  builtAt: new Date().toISOString(),
}
fs.writeFileSync(path.join(ARTIFACTS_DIR, 'build-info.json'), JSON.stringify(info, null, 2), 'utf8')

// Sanity print --version
const vres = runSyncCapture(outPath, ['--version'], { timeoutMs: 10000 })
console.log('[build-go] 产出二进制: ' + info.output + ' (' + info.sizeMB + ' MB)')
console.log('[build-go] SHA256: ' + sha256)
if (vres.stdout) console.log('[build-go] --version: ' + vres.stdout)
