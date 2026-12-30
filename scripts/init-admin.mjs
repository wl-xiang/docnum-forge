import path from 'node:path'
import fs from 'node:fs'
import crypto from 'node:crypto'
import { BIN_DIR, ROOT, run, runSyncCapture } from './lib.mjs'

// Cross-platform empty-DB initialization helper (calls `docnum-hub init-admin` CLI, never touches SQL).
function argVal(name, fallback) {
  const idx = process.argv.indexOf(name)
  if (idx !== -1 && idx + 1 < process.argv.length) return process.argv[idx + 1]
  return fallback
}

const targetDir = path.resolve(argVal('--dir', path.join(ROOT, 'bin')))
const exe = path.join(targetDir, process.platform === 'win32' ? 'docnum-hub.exe' : 'docnum-hub')
if (!fs.existsSync(exe)) {
  console.error('[init-admin] 未找到二进制：' + exe + '（请先执行 make build，或通过 --dir 指定二进制所在目录）')
  process.exit(2)
}

const name = argVal('--name', 'admin')
const displayName = argVal('--display-name', '系统管理员')
let password = argVal('--password', '')
const generated = !password
if (!password) password = crypto.randomBytes(12).toString('base64url').slice(0, 12) + 'A1'
// Ensure >= 8 chars after slice
if (password.length < 12) password = (password + 'aB3#xY9!').slice(0, 14)

const env = { ...process.env, DOCNUM_EXE_DIR: targetDir }
console.log('[init-admin] 在 ' + targetDir + ' 执行空库超管初始化（已有用户时服务端拒绝重复初始化）...')
const r = await run(exe, ['init-admin', '--name', name, '--password', password, '--display-name', displayName], {
  cwd: targetDir,
  env,
})
if (r.code !== 0) {
  console.error('[init-admin] 初始化失败（若非空库请直接登录；若是首次网页初始化，直接启动二进制读取 stdout 的 [setup] 一次性令牌链接即可）。')
  process.exit(r.code)
}
if (generated) {
  console.log('[init-admin] 随机生成的初始管理员密码（仅显示一次，请立即妥善保存并登录后修改）: ' + password)
}
console.log('[init-admin] 完成。启动 ' + path.basename(exe) + ' 后使用账号 ' + name + ' 登录。')
