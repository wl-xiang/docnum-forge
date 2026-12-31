#!/usr/bin/env node
// 表头对齐审计：遍历真实 DOM，逐页实测每个表头单元格的计算对齐方式，
// 找出同一张表内（或全站）左/右/居中混排的情况。
//
// 用法：node scripts/audit-table-align.mjs [--exe=bin/docnum-hub] [--routes=...]
// 输出：artifacts/table-align-audit.json

import fs from 'node:fs'
import path from 'node:path'
import { ARTIFACTS_DIR, ROOT, ensureDir } from './lib.mjs'
import { api, createTrackedPage, launchChrome84, sleep, startServer, stopServer } from './browser-helpers.mjs'

const PASSWORD = 'test@1234'
const args = {}
for (const a of process.argv.slice(2)) {
  const eq = a.indexOf('=')
  if (a.startsWith('--') && eq !== -1) args[a.slice(2, eq)] = a.slice(eq + 1)
}
const exe = path.resolve(args.exe || path.join(ROOT, 'bin', process.platform === 'win32' ? 'docnum-hub.exe' : 'docnum-hub'))
const ROUTES = (args.routes || '/my,/review,/templates,/imports/history,/numbers,/exports,/admin/users,/admin/workspaces,/admin/audit,/admin/seed,/settings').split(',')

const AUDIT_IN_PAGE = () => {
  const tables = []
  for (const table of Array.from(document.querySelectorAll('table.ui-table'))) {
    const heads = Array.from(table.querySelectorAll('thead th'))
    if (!heads.length) continue
    const cols = heads.map((th) => ({
      text: (th.textContent || '').trim(),
      align: getComputedStyle(th).textAlign,
      cls: th.className || '',
    }))
    // 只比较「含文本的表头」：勾选列是图标列（无文本），其居中属于图标语义而非表头文本对齐
    const textCols = cols.filter((c) => c.text.length > 0)
    const dataCols = textCols.filter((c) => c.cls.indexOf('col-actions') === -1)
    const actionCols = textCols.filter((c) => c.cls.indexOf('col-actions') !== -1)
    const dataAligns = Array.from(new Set(dataCols.map((c) => c.align)))
    const actionAligns = Array.from(new Set(actionCols.map((c) => c.align)))
    tables.push({
      headers: cols,
      textHeaders: textCols,
      dataAligns,
      actionAligns,
      distinct: Array.from(new Set(textCols.map((c) => c.align))),
      mixed:
        dataAligns.length > 1 ||
        actionAligns.length > 1 ||
        (dataAligns.length > 0 && dataAligns[0] !== 'left') ||
        (actionAligns.length > 0 && actionAligns[0] !== 'center'),
    })
  }
  return tables
}

const servers = []
let browser = null
const report = { generatedAt: new Date().toISOString(), routes: {}, mixedTables: 0, totalTables: 0 }
try {
  const inst = await startServer({ name: 'table-align', binPath: exe, enableSeed: true })
  servers.push(inst)
  const s = await api(inst, '', 'POST', '/setup', { token: inst.setupToken, username: 'admin', displayName: '系统管理员', password: PASSWORD })
  const tok = s.data.token
  const ws = (await api(inst, tok, 'POST', '/workspaces', { name: '办公室', description: '表头对齐审计用工作区' })).data
  const tpl = await api(inst, tok, 'POST', '/workspaces/' + ws.id + '/templates', { name: '办公室发文', blocks: [{ type: 'text', value: '粤公〔' }, { type: 'year', value: '2026' }, { type: 'text', value: '〕' }, { type: 'number' }, { type: 'text', value: '号' }], padWidth: 0, maxNumber: 0 })
  const u = (await api(inst, tok, 'POST', '/users', { username: 'limin', displayName: '李敏', password: PASSWORD })).data
  await api(inst, tok, 'POST', '/workspaces/' + ws.id + '/members', { userId: u.id, role: 'workspace_admin' })
  await api(inst, tok, 'POST', '/applications', { templateId: tpl.data.id, title: '表头对齐审计样例申请', remark: '' })

  const launched = await launchChrome84(['--force-color-profile=srgb'])
  browser = launched.browser
  const h = await createTrackedPage(browser, inst, { label: 'table-align' })
  await h.page.evaluateOnNewDocument((t) => {
    localStorage.setItem('docnum.token', t)
    localStorage.setItem('docnum.theme', 'light')
    localStorage.setItem('docnum.sidebarCollapsed', '0')
  }, tok)
  await h.page.setViewport({ width: 1500, height: 940 })

  for (const route of ROUTES) {
    await h.page.goto(inst.baseUrl + route, { waitUntil: 'networkidle0' })
    await sleep(450)
    const tables = await h.page.evaluate(AUDIT_IN_PAGE)
    const mixed = tables.filter((t) => t.mixed)
    report.routes[route] = { tables: tables.length, mixed: mixed.length, details: tables }
    report.totalTables += tables.length
    report.mixedTables += mixed.length
    console.log('[align] ' + route + '  表格 ' + tables.length + '  混排 ' + mixed.length)
    for (const t of mixed) {
      console.log('   ✗ 表头对齐不一致：数据列[' + (t.dataAligns.join('/') || '—') + '] 操作列[' + (t.actionAligns.join('/') || '—') + '] → ' + t.headers.map((c) => c.text + '(' + c.align + ')').join(' | '))
    }
  }

  ensureDir(ARTIFACTS_DIR)
  fs.writeFileSync(path.join(ARTIFACTS_DIR, 'table-align-audit.json'), JSON.stringify(report, null, 2), 'utf8')
  console.log('[align] 合计：表格 ' + report.totalTables + '，混排 ' + report.mixedTables + ' → artifacts/table-align-audit.json')
} finally {
  if (browser) await browser.close().catch(() => {})
  for (const s of servers) await stopServer(s)
}
