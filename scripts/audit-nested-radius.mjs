#!/usr/bin/env node
// 嵌套圆角深度审计器：遍历真实 DOM，按「同心 + 光学校正」规则逐对核验父子圆角。
//
// 判定口径（与 web/src/lib/radius.ts 一致）：
//   R = 父容器外圆角，B = 子组件独立使用时的圆角（取自全局刻度 4/6/8/12/16）
//   d = 父子两条外缘沿直边的距离（父描边 + 父内间距）
//   仅当子元素恰好铺满父容器的内容盒宽度（左右等距）时判定为「可同心角」，
//   否则属非等距角，保留子组件自身的形状。
//   d ≤ 0.5R        → r = R - d
//   0.5R < d ≤ 1.25R → r = 0.5R
//   1.25R < d < 2R   → r 由 0.5R 线性过渡到 B
//   d ≥ 2R           → r = B
//   过渡段与独立段不直接比较 r，而是由实际 r 反推 B，校验 B 属于全局刻度。
//
// 用法：
//   node scripts/audit-nested-radius.mjs [--exe=bin/docnum-hub] [--routes=/my,/review,...]
// 输出：artifacts/nested-radius-audit.json

import fs from 'node:fs'
import path from 'node:path'
import { ARTIFACTS_DIR, ROOT, ensureDir } from './lib.mjs'
import { api, createTrackedPage, launchChrome84, loginApi, sleep, startServer, stopServer } from './browser-helpers.mjs'

const PASSWORD = 'test@1234'
const args = {}
for (const a of process.argv.slice(2)) {
  const eq = a.indexOf('=')
  if (a.startsWith('--') && eq !== -1) args[a.slice(2, eq)] = a.slice(eq + 1)
}
const exe = path.resolve(args.exe || path.join(ROOT, 'bin', process.platform === 'win32' ? 'docnum-hub.exe' : 'docnum-hub'))
const ROUTES = (args.routes || '/my,/review,/templates,/imports/history,/numbers,/exports,/admin/users,/admin/workspaces,/admin/audit,/admin/seed,/settings,/apply').split(',')

// 在页面内执行：收集所有「铺满父容器内容盒宽度」的嵌套块并校验其圆角。
const AUDIT_IN_PAGE = () => {
  const SCALE = [4, 6, 8, 12, 16]
  const RAD = (el) => {
    const cs = getComputedStyle(el)
    const r = parseFloat(cs.borderTopLeftRadius)
    if (!Number.isFinite(r) || r <= 0) return null
    return {
      r,
      corners: [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius],
      border: [
        parseFloat(cs.borderTopWidth) || 0,
        parseFloat(cs.borderRightWidth) || 0,
        parseFloat(cs.borderBottomWidth) || 0,
        parseFloat(cs.borderLeftWidth) || 0,
      ],
      padding: [
        parseFloat(cs.paddingTop) || 0,
        parseFloat(cs.paddingRight) || 0,
        parseFloat(cs.paddingBottom) || 0,
        parseFloat(cs.paddingLeft) || 0,
      ],
    }
  }
  const desc = (el) => {
    const cls = typeof el.className === 'string' ? el.className.split(' ').filter(Boolean).slice(0, 3).join('.') : ''
    const testid = el.getAttribute && el.getAttribute('data-testid')
    return el.tagName.toLowerCase() + (cls ? '.' + cls : '') + (testid ? '[' + testid + ']' : '')
  }
  const blocks = []
  for (const el of Array.from(document.querySelectorAll('*'))) {
    const child = RAD(el)
    if (!child || child.r >= 999) continue
    let parent = el.parentElement
    while (parent && parent !== document.body) {
      if (RAD(parent)) break
      parent = parent.parentElement
    }
    if (!parent || parent === document.body) continue
    const pr = RAD(parent)
    const cr = el.getBoundingClientRect()
    const pb = parent.getBoundingClientRect()
    if (pb.width <= 0 || pb.height <= 0 || cr.width <= 0 || cr.height <= 0) continue
    const EPS = 1.5
    // 左右等距（铺满父容器内容盒宽度）才判定为可同心角；
    // d 取父子两条外缘沿直边的几何距离，可正确处理中间包裹层（如 modal-body 的内间距）
    const contentLeft = pb.left + pr.border[3] + pr.padding[3]
    const contentRight = pb.right - pr.border[1] - pr.padding[1]
    if (Math.abs(cr.left - contentLeft) > EPS || Math.abs(cr.right - contentRight) > EPS) continue
    const d = cr.left - pb.left
    const R = pr.r
    const actual = child.r
    let expected = null
    let impliedB = null
    if (d <= 0.5 * R) {
      expected = R - d
    } else if (d <= 1.25 * R) {
      expected = 0.5 * R
    } else {
      if (d < 2 * R) {
        const t = (d - 1.25 * R) / (0.75 * R)
        impliedB = 0.5 * R + (actual - 0.5 * R) / t
      } else {
        impliedB = actual
      }
      expected = SCALE.some((b) => Math.abs(b - impliedB) <= 0.01) ? actual : -1
    }
    const dims = [cr.width, cr.height].filter((v) => v > 0)
    if (expected !== null && dims.length) expected = Math.min(expected, Math.min.apply(null, dims) / 2)
    blocks.push({
      parent: desc(parent), parentR: R, child: desc(el), childR: actual,
      d: Number(d.toFixed(2)),
      expected: expected === null ? null : Number(expected.toFixed(2)),
      actual,
      impliedB: impliedB === null ? null : Number(impliedB.toFixed(2)),
      delta: expected === null ? 0 : Number((actual - expected).toFixed(2)),
      corners: child.corners,
    })
  }
  return blocks
}

const servers = []
let browser = null
const report = { generatedAt: new Date().toISOString(), routes: {}, violations: 0, checked: 0 }
try {
  const inst = await startServer({ name: 'radius-audit', binPath: exe, enableSeed: true })
  servers.push(inst)
  const s = await api(inst, '', 'POST', '/setup', { token: inst.setupToken, username: 'admin', displayName: '系统管理员', password: PASSWORD })
  const tok = s.data.token
  const ws = (await api(inst, tok, 'POST', '/workspaces', { name: '审计办公室', description: '嵌套圆角审计用工作区' })).data
  await api(inst, tok, 'POST', '/workspaces/' + ws.id + '/templates', { name: '审计模板', blocks: [{ type: 'text', value: '审〔' }, { type: 'year', value: '2026' }, { type: 'text', value: '〕' }, { type: 'number' }, { type: 'text', value: '号' }], padWidth: 0, maxNumber: 0 })

  const launched = await launchChrome84(['--force-color-profile=srgb'])
  browser = launched.browser
  const h = await createTrackedPage(browser, inst, { label: 'radius-audit' })
  await h.page.evaluateOnNewDocument((t) => {
    localStorage.setItem('docnum.token', t)
    localStorage.setItem('docnum.theme', 'light')
    localStorage.setItem('docnum.sidebarCollapsed', '0')
  }, tok)
  await h.page.setViewport({ width: 1500, height: 940 })

  const auditOne = async (label, blocks) => {
    const bad = blocks.filter((b) => b.delta > 0.51 || (b.expected !== null && b.expected < 0))
    report.routes[label] = { checked: blocks.length, violations: bad.length, blocks }
    report.checked += blocks.length
    report.violations += bad.length
    console.log('[audit] ' + label + '  嵌套对 ' + blocks.length + '  偏差 ' + bad.length)
    for (const b of bad) {
      console.log('   ✗ 父 ' + b.parent + ' R=' + b.parentR + ' → 子 ' + b.child + '  d=' + b.d + '  期望 r=' + b.expected + '  实际 r=' + b.actual + ' (Δ' + b.delta + ')')
    }
  }

  for (const route of ROUTES) {
    await h.page.goto(inst.baseUrl + route, { waitUntil: 'networkidle0' })
    await sleep(450)
    await auditOne(route, await h.page.evaluate(AUDIT_IN_PAGE))
  }

  // 弹层（模板构建器）内的嵌套圆角同样纳入核验：构建画布 → chip → 内控件/徽标
  await h.page.goto(inst.baseUrl + '/templates', { waitUntil: 'networkidle0' })
  await sleep(450)
  const opened = await h.page.$('[data-testid="create-template-btn"]')
  if (opened) {
    await opened.click()
    await h.page.waitForSelector('.modal-panel', { visible: true, timeout: 8000 })
    await sleep(450)
    await auditOne('/templates#modal', await h.page.evaluate(AUDIT_IN_PAGE))
  }

  ensureDir(ARTIFACTS_DIR)
  fs.writeFileSync(path.join(ARTIFACTS_DIR, 'nested-radius-audit.json'), JSON.stringify(report, null, 2), 'utf8')
  console.log('[audit] 合计：嵌套对 ' + report.checked + '，偏差 ' + report.violations + ' → artifacts/nested-radius-audit.json')
} finally {
  if (browser) await browser.close().catch(() => {})
  for (const s of servers) await stopServer(s)
}
