#!/usr/bin/env node
// 组件间距审计：遍历真实 DOM，找出「过窄间距」与「重叠」问题，并统计各处间距分布。
//
// 判定：
//   重叠    → 两个相邻可交互/可见块的水平或垂直间距 < 0
//   过窄    → 同组元素间距 < 8px（--sp-2），且两者都不是同一控件内部的元素
//   目标线  → 同组元素间距统一为 16px（--sp-4），控件与按钮、控件与控件均如此
//
// 用法：node scripts/audit-spacing.mjs [--exe=bin/docnum-hub] [--routes=...]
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
const ROUTES = (args.routes || '/admin/users,/admin/workspaces,/admin/audit,/admin/seed').split(',')
const MIN_GAP = 8
const TARGET_GAP = 16

const AUDIT_IN_PAGE = (MIN_GAP) => {
  const desc = (el) => {
    const cls = typeof el.className === 'string' ? el.className.split(' ').filter(Boolean).slice(0, 3).join('.') : ''
    const testid = el.getAttribute && el.getAttribute('data-testid')
    return el.tagName.toLowerCase() + (cls ? '.' + cls : '') + (testid ? '[' + testid + ']' : '')
  }
  const visible = (el) => {
    const r = el.getBoundingClientRect()
    if (r.width <= 0 || r.height <= 0) return false
    const cs = getComputedStyle(el)
    if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) return false
    return true
  }
  const findings = []
  const rows = []
  // 1) 同一行的相邻交互控件之间的水平间距
  const interactive = Array.from(document.querySelectorAll('button, input, select, .select-trigger, .input, .btn, a[href]')).filter((el) => {
    if (!visible(el)) return false
    if (el.closest('.select-menu') || el.closest('[role="dialog"]') || el.closest('.ui-tooltip')) return false
    if (el.classList.contains('input') && el.closest('.field')) return false // 输入框本体由 .field 包裹
    return true
  })
  const byRow = new Map()
  for (const el of interactive) {
    const r = el.getBoundingClientRect()
    const key = Math.round(r.top / 8)
    if (!byRow.has(key)) byRow.set(key, [])
    byRow.get(key).push({ el, r })
  }
  for (const [, group] of byRow) {
    group.sort((a, b) => a.r.left - b.r.left)
    for (let i = 0; i < group.length - 1; i++) {
      const a = group[i]
      const b = group[i + 1]
      // 仅比较视觉上同一行、且不重叠的相邻控件
      const gap = b.r.left - a.r.right
      if (gap < 0) continue
      if (gap > 40) continue
      const overlapY = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top)
      if (overlapY < Math.min(a.r.height, b.r.height) * 0.5) continue
      rows.push({ a: desc(a.el), b: desc(b.el), gap: Number(gap.toFixed(1)) })
      if (gap < MIN_GAP) findings.push({ kind: '过窄', a: desc(a.el), b: desc(b.el), gap: Number(gap.toFixed(1)), axis: '水平' })
    }
  }
  // 2) 卡片内直接子块之间的垂直间距（按「绘制内容边缘」计算，排除元素自身 padding 造成的假零距）
  const paintedBottom = (el) => {
    const r = el.getBoundingClientRect()
    const pb = parseFloat(getComputedStyle(el).paddingBottom) || 0
    return r.bottom - pb
  }
  const paintedTop = (el) => {
    const r = el.getBoundingClientRect()
    const pt = parseFloat(getComputedStyle(el).paddingTop) || 0
    return r.top + pt
  }
  for (const card of Array.from(document.querySelectorAll('.card'))) {
    if (!visible(card)) continue
    const kids = Array.from(card.children).filter(visible)
    for (let i = 0; i < kids.length - 1; i++) {
      const gap = paintedTop(kids[i + 1]) - paintedBottom(kids[i])
      if (gap < 0) {
        findings.push({ kind: '重叠', a: desc(kids[i]), b: desc(kids[i + 1]), gap: Number(gap.toFixed(1)), axis: '垂直' })
      } else if (gap < MIN_GAP) {
        findings.push({ kind: '过窄', a: desc(kids[i]), b: desc(kids[i + 1]), gap: Number(gap.toFixed(1)), axis: '垂直' })
      }
    }
  }
  // 3) 页面顶层卡片之间的垂直间距
  const topCards = Array.from(document.querySelectorAll('.page-container > .card')).filter(visible)
  for (let i = 0; i < topCards.length - 1; i++) {
    const gap = topCards[i + 1].getBoundingClientRect().top - topCards[i].getBoundingClientRect().bottom
    if (gap < MIN_GAP) findings.push({ kind: gap < 0 ? '重叠' : '过窄', a: desc(topCards[i]), b: desc(topCards[i + 1]), gap: Number(gap.toFixed(1)), axis: '卡片间' })
  }
  return { findings, rows }
}

const servers = []
let browser = null
const report = { generatedAt: new Date().toISOString(), routes: {}, findings: 0 }
try {
  const inst = await startServer({ name: 'spacing-audit', binPath: exe, enableSeed: true })
  servers.push(inst)
  const s = await api(inst, '', 'POST', '/setup', { token: inst.setupToken, username: 'admin', displayName: '系统管理员', password: PASSWORD })
  const tok = s.data.token
  const ws = (await api(inst, tok, 'POST', '/workspaces', { name: '办公室', description: '间距审计用工作区' })).data
  const u = (await api(inst, tok, 'POST', '/users', { username: 'limin', displayName: '李敏', password: PASSWORD })).data
  await api(inst, tok, 'POST', '/workspaces/' + ws.id + '/members', { userId: u.id, role: 'workspace_admin' })
  await api(inst, tok, 'POST', '/workspaces/' + ws.id + '/templates', { name: '办公室发文', blocks: [{ type: 'text', value: '粤公〔' }, { type: 'year', value: '2026' }, { type: 'text', value: '〕' }, { type: 'number' }, { type: 'text', value: '号' }], padWidth: 0, maxNumber: 0 })

  const launched = await launchChrome84(['--force-color-profile=srgb'])
  browser = launched.browser
  const h = await createTrackedPage(browser, inst, { label: 'spacing-audit' })
  await h.page.evaluateOnNewDocument((t) => {
    localStorage.setItem('docnum.token', t)
    localStorage.setItem('docnum.theme', 'light')
    localStorage.setItem('docnum.sidebarCollapsed', '0')
  }, tok)
  await h.page.setViewport({ width: 1500, height: 940 })

  for (const route of ROUTES) {
    await h.page.goto(inst.baseUrl + route, { waitUntil: 'networkidle0' })
    await sleep(500)
    const { findings, rows } = await h.page.evaluate(AUDIT_IN_PAGE, MIN_GAP)
    report.routes[route] = { findings, rows }
    report.findings += findings.length
    console.log('[spacing] ' + route + '  问题 ' + findings.length)
    for (const f of findings) console.log('   ✗ ' + f.kind + ' ' + f.axis + ' ' + f.a + ' ↔ ' + f.b + '  gap=' + f.gap + 'px')
  }
  ensureDir(ARTIFACTS_DIR)
  fs.writeFileSync(path.join(ARTIFACTS_DIR, 'spacing-audit.json'), JSON.stringify(report, null, 2), 'utf8')
  console.log('[spacing] 合计问题 ' + report.findings + ' → artifacts/spacing-audit.json')
} finally {
  if (browser) await browser.close().catch(() => {})
  for (const s of servers) await stopServer(s)
}
