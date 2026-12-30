import fs from 'node:fs'
import path from 'node:path'
import { ARTIFACTS_DIR, ensureDir } from './lib.mjs'

// 示例数据脚本（走真实创建流程）：通过运行中服务的 HTTP API 触发种子生成与清除，不直接写 SQLite。
// 测试账号密码统一为 test@1234。
//
// 为什么默认 --smoke=readonly 而不在批次账号下建单？
// 服务端 PurgeSeed 有防误删真实数据保护：只要批次模板下出现非本批次申请（撤销/作废状态也算）、
// 批次用户名下出现批次外申请、样例工作区混入非批次成员/模板、或批次用户加入其他工作区，均返回 409 拒绝清除。
// 因此默认仅做“样例账号 test@1234 登录 + 读取样例工作区/模板”只读自验，保证种子批次随后可一键零残留清除。

function argVal(name, fallback) {
  const idx = process.argv.indexOf(name)
  if (idx !== -1 && idx + 1 < process.argv.length) return process.argv[idx + 1]
  return fallback
}

const baseUrl = argVal('--url', process.env.DOCNUM_URL || 'http://127.0.0.1:8080').replace(/\/$/, '')
const adminUser = argVal('--user', process.env.DOCNUM_ADMIN_USER || 'admin')
const adminPass = argVal('--password', process.env.DOCNUM_ADMIN_PASSWORD || '')
const purgeBatchArg = argVal('--purge-batch', '')
const purgeLatest = process.argv.includes('--purge-latest')
const purgeAfterGenerate = process.argv.includes('--purge-after-generate')
const smokeMode = argVal('--smoke', 'readonly') // readonly | apply | none

if (!adminPass) {
  console.error('[seed-demo] 请通过 --password 或环境变量 DOCNUM_ADMIN_PASSWORD 提供超级管理员密码。')
  console.error('用法: node scripts/seed-demo.mjs --url http://127.0.0.1:8080 --user admin --password <pwd> [--smoke readonly|apply|none] [--purge-batch <id>|--purge-latest|--purge-after-generate]')
  process.exit(2)
}

async function req(method, apiPath, body, token) {
  const headers = {}
  if (token) headers['Authorization'] = 'Bearer ' + token
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  if (apiPath.endsWith('/applications')) headers['Idempotency-Key'] = 'seed-demo-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10)
  const res = await fetch(baseUrl + '/api/v1' + apiPath, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  let parsed = null
  try {
    parsed = JSON.parse(text)
  } catch {
    parsed = { message: text.slice(0, 300) }
  }
  return { status: res.status, body: parsed }
}

const login = await req('POST', '/auth/login', { username: adminUser, password: adminPass })
if (login.status !== 200 || !login.body?.data?.token) {
  console.error('[seed-demo] 超管登录失败：HTTP ' + login.status + ' ' + (login.body?.message || ''))
  process.exit(3)
}
const token = login.body.data.token
console.log('[seed-demo] 超管 ' + adminUser + ' 登录成功，目标服务：' + baseUrl)

async function doPurge(batchId) {
  const p = await req('POST', '/admin/seed/purge', { batchId: Number(batchId) }, token)
  if (p.status !== 200) {
    console.error('[seed-demo] 清除批次 #' + batchId + ' 失败：HTTP ' + p.status + ' ' + (p.body?.message || ''))
    if (p.status === 409) {
      console.error('[seed-demo] 这是服务端「防误删真实数据」保护（409）：当批次工作区/模板/成员/用户与批次外数据发生混用（含已撤销的批次外申请记录）时拒绝整批删除，请先人工核对业务数据。')
    }
    process.exit(4)
  }
  console.log('[seed-demo] 已清除种子批次 #' + batchId + ':', JSON.stringify(p.body.data))
  return p.body.data
}

async function doSmoke(data) {
  if (smokeMode === 'none') return { mode: 'none', result: '未执行自验（--smoke none）' }
  const sampleUser = (data.sampleAccounts || []).find((a) => a !== adminUser && !a.startsWith('seed_admin')) || (data.sampleAccounts || [])[0]
  if (!sampleUser) return { mode: smokeMode, result: '未执行（无普通成员样例账号）' }
  const sl = await req('POST', '/auth/login', { username: sampleUser, password: data.seedPassword || 'test@1234' })
  if (sl.status !== 200) {
    console.error('[seed-demo] 样例账号 ' + sampleUser + ' 使用统一密码登录失败！HTTP ' + sl.status)
    process.exit(7)
  }
  const stoken = sl.body.data.token
  const me = await req('GET', '/auth/me', undefined, stoken)
  const wsItems = (me.body?.data?.workspaces || []).filter((w) => w.status === 'active' && w.name.indexOf('样例') === 0)
  const ws = wsItems[0] || (me.body?.data?.workspaces || [])[0]
  if (!ws) {
    console.error('[seed-demo] 样例账号登录成功但未找到所属样例工作区')
    process.exit(7)
  }
  const tpls = await req('GET', '/workspaces/' + ws.id + '/templates?status=active', undefined, stoken)
  const tplList = tpls.body?.data?.items || []
  let summary = ''
  if (smokeMode === 'apply' && tplList.length > 0) {
    const tpl = tplList[0]
    const app = await req('POST', '/workspaces/' + ws.id + '/applications', { templateId: tpl.id, title: '示例数据脚本真实流程冒烟', remark: '申请后撤销回池（注意：此记录会导致后续拒绝整批清除）' }, stoken)
    if (app.status === 201 || app.status === 200) {
      const appId = app.body.data.id || app.body.data.applicationId
      const display = app.body.data.display
      const cancel = await req('POST', '/workspaces/' + ws.id + '/applications/' + appId + '/cancel', undefined, stoken)
      summary = cancel.status === 200
        ? '成功：账号 ' + sampleUser + ' 登录、真实取号 ' + display + ' 并撤销回池'
        : '取号成功但撤销失败 HTTP ' + cancel.status
    } else {
      summary = '申请冒烟未通过：HTTP ' + app.status + ' ' + (app.body?.message || '')
    }
    console.warn('[seed-demo] 警告：--smoke apply 已产生非本批次申请记录，受防误删保护，该批次后续通过 --purge-batch 清除将被 409 拒绝（即使撤销）。')
  } else {
    summary = '只读自验通过：账号 ' + sampleUser + ' 用统一密码登录成功，所属样例工作区「' + ws.name + '」启用模板 ' + tplList.length + ' 个（未创建批次外记录，可安全清除）'
  }
  console.log('[seed-demo] 样例账号自验（' + smokeMode + '）：' + summary)
  return { mode: smokeMode, sampleAccount: sampleUser, workspace: ws.name, templateCount: tplList.length, summary }
}

if (purgeBatchArg && purgeBatchArg !== '0') {
  await doPurge(purgeBatchArg === 'latest' ? await getLatestBatchId() : purgeBatchArg)
  process.exit(0)
}
if (purgeLatest) {
  await doPurge(await getLatestBatchId())
  process.exit(0)
}

async function getLatestBatchId() {
  const st = await req('GET', '/admin/seed/status', undefined, token)
  if (st.status !== 200 || !st.body?.data?.latest?.id) {
    console.error('[seed-demo] 查询最新批次失败或无已生成批次：HTTP ' + st.status)
    process.exit(5)
  }
  return st.body.data.latest.id
}

const st = await req('GET', '/admin/seed/status', undefined, token)
if (st.status === 404 || (st.status === 200 && st.body?.data && st.body.data.enabled === false)) {
  console.error('[seed-demo] 目标服务未开启测试数据开关（enable_seed）。请用 --enable-seed 启动服务，或在 config.json 中设置 app.enable_seed=true 后重启。')
  process.exit(5)
}

const cfg = {
  workspaces: Number(argVal('--workspaces', '2')),
  usersPerWorkspace: Number(argVal('--users-per-ws', '5')),
  templatesPerWorkspace: Number(argVal('--templates-per-ws', '2')),
  applicationsPerTemplate: Number(argVal('--apps-per-tpl', '30')),
  seed: Number(argVal('--seed', '0')),
}
console.log('[seed-demo] 调用真实种子生成接口 /admin/seed，参数：', JSON.stringify(cfg))
const gen = await req('POST', '/admin/seed', cfg, token)
if (gen.status !== 200 || !gen.body?.data) {
  console.error('[seed-demo] 生成失败：HTTP ' + gen.status + ' ' + (gen.body?.message || ''))
  process.exit(6)
}
const data = gen.body.data
console.log('[seed-demo] 生成完成：批次 #' + data.batchId + '，耗时 ' + data.elapsedMs + ' ms')
console.log('  工作区=' + data.workspaces + '，用户=' + data.users + '，模板=' + data.templates + '，申请=' + data.applications + '，回池可用号=' + data.availableNumbers)
console.log('  样例账号：' + data.sampleAccounts.join(', ') + '，统一密码：' + data.seedPassword)

const smokeResult = await doSmoke(data)
let purgedResult = null
if (purgeAfterGenerate) {
  purgedResult = await doPurge(data.batchId)
}

ensureDir(ARTIFACTS_DIR)
fs.writeFileSync(
  path.join(ARTIFACTS_DIR, 'seed-demo-result.json'),
  JSON.stringify({ generatedAt: new Date().toISOString(), result: data, smoke: smokeResult, purged: purgedResult }, null, 2),
  'utf8'
)
