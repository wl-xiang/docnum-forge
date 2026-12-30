import fs from 'node:fs'
import path from 'node:path'
import { ARTIFACTS_DIR, BIN_DIR } from './lib.mjs'

// Keep dist/ in place (or recreate placeholder) so `go build`/`go test` never fail on missing go:embed dir.
for (const d of [BIN_DIR]) {
  if (fs.existsSync(d)) fs.rmSync(d, { recursive: true, force: true })
}
if (fs.existsSync(ARTIFACTS_DIR)) {
  for (const ent of fs.readdirSync(ARTIFACTS_DIR)) {
    if (ent.startsWith('tmp-')) {
      fs.rmSync(path.join(ARTIFACTS_DIR, ent), { recursive: true, force: true })
    }
  }
}
console.log('[clean] 已清理 bin/ 与临时产物（保留 dist/ 与测试报告，避免破坏 go:embed 编译）。')
