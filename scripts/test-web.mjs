import path from 'node:path'
import { ARTIFACTS_DIR, NODE_BIN, WEB_DIR, run } from './lib.mjs'

const r = await run(
  NODE_BIN,
  [path.join(WEB_DIR, 'node_modules', 'vitest', 'vitest.mjs'), 'run', '--reporter=verbose'],
  { cwd: WEB_DIR, logFile: path.join(ARTIFACTS_DIR, 'test-web.log') }
)
process.exit(r.code)
