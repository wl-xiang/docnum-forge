import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { ARTIFACTS_DIR, ROOT, ensureDir } from './lib.mjs'
import {
  allPageHelpers,
  api,
  createTrackedPage,
  launchChrome84,
  loginApi,
  runTestdataTool,
  buildTestdataTool,
  sleep,
  startServer,
  stopServer,
} from './browser-helpers.mjs'

const require = createRequire(import.meta.url)
const { PNG } = require('pngjs')

// ============================================================================
// make visual：真实 Chrome 84 全页面浅色/深色截图 + WCAG 对比度 + 深色漏浅色扫描
// + 主题持久化/首帧无闪烁 + 令牌审计 + 跨域/资源/报错检查 + 视觉回归基线对比
// 产物：
//   docs/screenshots/<name>-light.png / <name>-dark.png（15 页面 × 2 主题 = 30 张）
//   tests/visual-baseline/<name>-<theme>.png（像素回归基线）
//   artifacts/visual-report.json（完整审计与对比报告）
// ============================================================================

const args = process.argv.slice(2)
const UPDATE_BASELINE = args.includes('--update-baseline')
const PASSWORD = 'test@1234'
const SHOT_DIR = path.join(ROOT, 'docs', 'screenshots')
const BASELINE_DIR = path.join(ROOT, 'tests', 'visual-baseline')
ensureDir(SHOT_DIR)
ensureDir(BASELINE_DIR)
ensureDir(ARTIFACTS_DIR)

function assert(cond, msg) {
  if (!cond) throw new Error('视觉断言失败：' + msg)
}

async function seedRichData(inst, adminToken) {
  const mkWs = async (name, desc) => {
    const r = await api(inst, adminToken, 'POST', '/workspaces', { name, description: desc })
    return r.data.id
  }
  const wsOffice = await mkWs('办公室', '党政办公室日常公文发文管理')
  const wsFinance = await mkWs('财政局', '预算与国库科文号管理')

  const mkUser = async (username, displayName, wsId, role) => {
    const u = await api(inst, adminToken, 'POST', '/users', { username, displayName, password: PASSWORD })
    const m = await api(inst, adminToken, 'POST', `/workspaces/${wsId}/members`, { userId: u.data.id, role })
    const l = await loginApi(inst, username, PASSWORD)
    return { id: u.data.id, token: l.token, role: m.data && m.data.role }
  }
  const uUsers = []
  const names = [
    ['zhangwei', '张伟'], ['limin', '李敏'], ['wangqiang', '王强'], ['zhaolei', '赵磊'],
    ['chenjing', '陈静'], ['liuyang', '刘洋'], ['sunna', '孙娜'], ['zhoutao', '周涛'],
  ]
  for (let i = 0; i < names.length; i++) {
    const [u, d] = names[i]
    const uu = await mkUser(u, d, i < 6 ? wsOffice : wsFinance, i === 0 ? 'workspace_admin' : 'member')
    uUsers.push({ ...uu, username: u, displayName: d })
  }

  const tplDefs = [
    { name: '办公室发文', blocks: [{ type: 'text', value: '粤公〔' }, { type: 'year', value: '2026' }, { type: 'text', value: '〕' }, { type: 'number' }, { type: 'text', value: '号' }], padWidth: 0, maxNumber: 0 },
    { name: '办公室函件', blocks: [{ type: 'text', value: '粤公办函〔' }, { type: 'year', value: '2026' }, { type: 'text', value: '〕' }, { type: 'number' }, { type: 'text', value: '号' }], padWidth: 0, maxNumber: 0 },
    { name: '会议纪要（归档样式）', blocks: [{ type: 'text', value: '纪要〔' }, { type: 'year', value: '2025' }, { type: 'text', value: '〕第' }, { type: 'number' }, { type: 'text', value: '期' }], padWidth: 0, maxNumber: 0 },
  ]
  const tplIds = []
  for (const td of tplDefs) {
    const r = await api(inst, adminToken, 'POST', `/workspaces/${wsOffice}/templates`, { ...td })
    tplIds.push(r.data.id)
  }
  // Finance template too
  await api(inst, adminToken, 'POST', `/workspaces/${wsFinance}/templates`, {
    name: '财政发文',
    blocks: [{ type: 'text', value: '粤财发〔' }, { type: 'year', value: '2026' }, { type: 'text', value: '〕' }, { type: 'number' }, { type: 'text', value: '号' }],
    padWidth: 0, maxNumber: 0,
  })

  // Rich pool states via applications in various statuses
  const titles = [
    '关于做好年度政务公开工作的通知', '关于印发机关内部管理制度修订稿的函', '关于召开季度重点工作推进会议的请示',
    '关于加强公文处理与档案归档管理的通知', '关于报送上半年工作总结和下半年计划的报告', '关于组织干部职工业务培训的通知',
    '关于调整信息化建设项目预算的函', '关于推进数字政府建设试点工作实施方案', '关于规范公文文号管理有关事项的通知',
    '关于开展安全生产大检查工作方案', '关于表彰年度先进集体的决定', '关于机关节能降耗工作情况的通报',
  ]
  let idx = 0
  const applyAs = async (who, tplId, title, suffix) => {
    const r = await api(inst, who, 'POST', `/workspaces/${wsOffice}/applications`, { templateId: tplId, title, remark: '示例说明：' + suffix }, { 'Idempotency-Key': `vis-${Date.now()}-${idx++}` })
    return r.data
  }
  // Admin's own records in /my covering statuses
  const adminMe = await api(inst, adminToken, 'GET', '/auth/me')
  const adminOwns = []
  for (let k = 0; k < 5; k++) adminOwns.push(await applyAs(adminToken, tplIds[0], '办公室经办人呈批事项第' + (k + 1) + '号', '管理员本人申请'))
  await api(inst, adminToken, 'POST', `/workspaces/${wsOffice}/applications/${adminOwns[1].id}/approve`, { comment: '同意按程序办理' })
  await api(inst, adminToken, 'POST', `/workspaces/${wsOffice}/applications/${adminOwns[2].id}/reject`, { comment: '请补充发文依据与主送单位' })
  await api(inst, adminToken, 'POST', `/workspaces/${wsOffice}/applications/${adminOwns[3].id}/cancel`, {})
  void adminMe

  // Member applications: pending for review table, plus approved/rejected
  for (let i = 0; i < 16; i++) {
    const who = uUsers[i % uUsers.length].token
    const a = await applyAs(who, tplIds[i % 2], titles[i % titles.length] + '（批次' + (i + 1) + '）', '成员申请')
    if (i % 4 === 2) await api(inst, adminToken, 'POST', `/workspaces/${wsOffice}/applications/${a.id}/approve`, { comment: '审核通过' })
    else if (i % 4 === 3) await api(inst, adminToken, 'POST', `/workspaces/${wsOffice}/applications/${a.id}/reject`, { comment: '标题表述不规范，请修改后重报' })
  }

  // Void one approved record via super admin API to populate 作废 status and audit
  const approvedList = await api(inst, adminToken, 'GET', `/workspaces/${wsOffice}/applications?status=approved&pageSize=50`)
  if (approvedList.data.items.length > 0) {
    await api(inst, adminToken, 'POST', `/workspaces/${wsOffice}/applications/${approvedList.data.items[0].id}/void`, { reason: '原文件废止，收回作废文号' })
  }

  // Archive one template (after cancelling its pending if any — tplDefs[2] has no pending)
  await api(inst, adminToken, 'POST', `/workspaces/${wsOffice}/templates/${tplIds[2]}/archive`, {})

  // Dedicated preview template for HistoryImport non-modal preview card screenshot
  const prevTpl = await api(inst, adminToken, 'POST', `/workspaces/${wsOffice}/templates`, {
    name: '历史补录模板',
    blocks: [{ type: 'text', value: '粤公〔' }, { type: 'year', value: '2024' }, { type: 'text', value: '〕' }, { type: 'number' }, { type: 'text', value: '号' }],
    padWidth: 0, maxNumber: 0,
  })

  // Generate one seed batch via real API so AdminSeedPage status card shows non-zero counts
  const seedR = await api(inst, adminToken, 'POST', '/admin/seed', { workspaces: 2, usersPerWorkspace: 3, templatesPerWorkspace: 2, applicationsPerTemplate: 12, seed: 20261230 })
  if (seedR.status !== 200 && seedR.status !== 201) {
    console.warn('[visual] 种子批次生成返回非 2xx（AdminSeedPage 状态卡仍渲染）：', seedR.status, seedR.message)
  }

  return { wsOffice, wsFinance, tplIds, prevTplId: prevTpl.data.id }
}

// In-page audit function (serialized by puppeteer evaluate; must be self-contained)
function auditInPage(theme) {
  function parseColor(s) {
    const m = /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i.exec(s || '')
    if (!m) return { r: 0, g: 0, b: 0, a: 0 }
    return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] === undefined ? 1 : Number(m[4]) }
  }
  function over(fg, bg) {
    // fg over bg (bg assumed opaque or composite step)
    const a = fg.a + bg.a * (1 - fg.a)
    if (a === 0) return { r: 0, g: 0, b: 0, a: 0 }
    return {
      r: (fg.r * fg.a + bg.r * bg.a * (1 - fg.a)) / a,
      g: (fg.g * fg.a + bg.g * bg.a * (1 - fg.a)) / a,
      b: (fg.b * fg.a + bg.b * bg.a * (1 - fg.a)) / a,
      a,
    }
  }
  function lum(c) {
    const f = (v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4) }
    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b)
  }
  function ratio(l1, l2) {
    const hi = Math.max(l1, l2), lo = Math.min(l1, l2)
    return (hi + 0.05) / (lo + 0.05)
  }

  const rootStyles = getComputedStyle(document.documentElement)
  const pageBg = rootStyles.getPropertyValue('--bg').trim()
  const isLight = theme === 'light'
  // Base canvas candidates: solid --bg plus the page gradient stops for conservative coverage
  const baseCandidates = isLight ? ['#f5f7fb', '#eef2f9', '#e8eef8', pageBg] : ['#0b0f17', '#101725', '#131b2b', pageBg]

  const contrastFails = []
  const contrastSamples = []
  let checkedTexts = 0
  let skippedDisabledTexts = 0
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, null)
  const textNodes = []
  let walkNode = null
  while ((walkNode = walker.nextNode())) textNodes.push(walkNode)
  for (let ti = 0; ti < textNodes.length; ti++) {
    const curTextNode = textNodes[ti]
    if (!curTextNode || curTextNode.nodeType !== 3) continue
    const raw = curTextNode.nodeValue || ''
    const txt = raw.replace(/\s+/g, ' ').trim()
    if (!txt) continue
    const el = curTextNode.parentElement || curTextNode.parentNode
    if (!el || el.nodeType !== 1) continue
    const tag = el.tagName
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'TITLE' || tag === 'HEAD') continue
    if (el.closest('button:disabled, input:disabled, select:disabled, textarea:disabled, [aria-disabled="true"]')) {
      skippedDisabledTexts++
      continue
    }
    // Visibility & opacity accumulation up ancestor chain
    let visible = true
    let opacityProd = 1
    let cur = el
    while (cur && cur !== document.documentElement) {
      const cs = getComputedStyle(cur)
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') { visible = false; break }
      const op = cs.opacity === '' ? 1 : Number(cs.opacity)
      opacityProd *= op
      cur = cur.parentElement
    }
    if (!visible || opacityProd < 0.01) continue
    const rect = el.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) continue

    // Effective foreground (alpha = intrinsic alpha * opacityProd, composited later)
    const fgRaw = parseColor(getComputedStyle(el).color)
    const fgEff = { r: fgRaw.r, g: fgRaw.g, b: fgRaw.b, a: fgRaw.a * opacityProd }

    // Effective background layers from element upward until opaque (or root)
    const layers = []
    cur = el
    while (cur) {
      const cs = getComputedStyle(cur)
      const bg = parseColor(cs.backgroundColor)
      if (bg.a > 0) layers.push(bg)
      if (bg.a >= 0.999 || cur === document.body || cur === document.documentElement) break
      cur = cur.parentElement
    }
    // Resolve background over each candidate canvas and pick the MINIMUM contrast (most conservative for gradients)
    let minR = Infinity
    let bestBgStr = ''
    let bestFgStr = ''
    for (const bcStr of baseCandidates) {
      let base = parseColor(bcStr)
      // layers collected inner->outer: paint outer->inner so inner covers outer
      for (let i = layers.length - 1; i >= 0; i--) {
        const L = layers[i]
        if (i === layers.length - 1 && L.a >= 0.999) { base = L; continue }
        // L over current base
        const r = (L.r * L.a + base.r * base.a * (1 - L.a)) / 1
        const g = (L.g * L.a + base.g * base.a * (1 - L.a)) / 1
        const b = (L.b * L.a + base.b * base.a * (1 - L.a)) / 1
        base = { r, g, b, a: 1 }
      }
      const fgFinal = over(fgEff, base)
      const r = ratio(lum(fgFinal), lum(base))
      if (r < minR) {
        minR = r
        bestBgStr = 'rgb(' + Math.round(base.r) + ',' + Math.round(base.g) + ',' + Math.round(base.b) + ')'
        bestFgStr = 'rgba(' + Math.round(fgFinal.r) + ',' + Math.round(fgFinal.g) + ',' + Math.round(fgFinal.b) + ',' + Number(fgFinal.a.toFixed(2)) + ')'
      }
    }
    checkedTexts++
    const entry = { tag: tag.toLowerCase(), cls: String(el.className || '').slice(0, 60), text: txt.slice(0, 36), ratio: Number(minR.toFixed(3)), fg: bestFgStr, bg: bestBgStr }
    if (contrastSamples.length < 2000) contrastSamples.push(entry)
    if (minR < 4.5) contrastFails.push(entry)
  }

  // Dark mode large light-surface leak scan (area >= 2000px^2, near-white opaque composite bg)
  const largeLightBlocksInDark = []
  if (theme === 'dark') {
    const all = document.querySelectorAll('body *')
    for (let i = 0; i < all.length; i++) {
      const e = all[i]
      const cs = getComputedStyle(e)
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) < 0.2) continue
      const r = e.getBoundingClientRect()
      if (r.width * r.height < 2000 || r.width === 0) continue
      const bg = parseColor(cs.backgroundColor)
      // Composite single color over dark page bg
      const eff = bg.a >= 1 ? bg : { r: bg.r * bg.a + 11 * (1 - bg.a), g: bg.g * bg.a + 15 * (1 - bg.a), b: bg.b * bg.a + 23 * (1 - bg.a), a: 1 }
      if (lum(eff) > 0.78 && e.getAttribute('data-allow-white') !== 'true') {
        largeLightBlocksInDark.push({ tag: e.tagName.toLowerCase(), cls: String(e.className || '').slice(0, 80), area: Math.round(r.width * r.height), bg: cs.backgroundColor, rect: { w: Math.round(r.width), h: Math.round(r.height) } })
      }
    }
  }

  // Flex gap physical spacing audit (proves Chrome 84 polyfill leaves zero gapless flex rows)
  const flexGapSamples = []
  let flexGapBrokenCount = 0
  const flexEls = document.querySelectorAll('div, button, nav, header, span')
  for (let i = 0; i < flexEls.length && flexGapSamples.length < 25; i++) {
    const f = flexEls[i]
    const cs = getComputedStyle(f)
    if (cs.display !== 'flex' && cs.display !== 'inline-flex') continue
    const cg = parseFloat(cs.columnGap)
    if (isNaN(cg) || cg < 8) continue
    if ((cs.flexDirection || 'row').indexOf('column') === 0) continue
    const kids = []
    for (let k = 0; k < f.children.length; k++) {
      const ch = f.children[k]
      const kcs = getComputedStyle(ch)
      const r = ch.getBoundingClientRect()
      if (kcs.position !== 'absolute' && kcs.position !== 'fixed' && r.width > 0 && r.height > 0) kids.push(r)
    }
    if (kids.length < 2) continue
    // Find first same-row adjacent pair
    for (let k = 0; k + 1 < kids.length; k++) {
      if (Math.abs(kids[k].top - kids[k + 1].top) < 4) {
        const measured = Number((kids[k + 1].left - kids[k].right).toFixed(2))
        flexGapSamples.push({ cls: String(f.className || '').slice(0, 40), cssGap: cg, measured })
        if (measured < cg - 1) flexGapBrokenCount++
        break
      }
    }
  }

  // Token audit
  function csOf(sel, prop) {
    const e = document.querySelector(sel)
    return e ? getComputedStyle(e)[prop] : null
  }
  const tokens = {
    rootRadii: ['--r-xs', '--r-sm', '--r-md', '--r-lg', '--r-xl', '--r-2xl'].map((k) => rootStyles.getPropertyValue(k).trim()),
    rootSpacings: ['--s-1', '--s-2', '--s-3', '--s-4', '--s-5', '--s-6', '--s-8', '--s-10'].map((k) => rootStyles.getPropertyValue(k).trim()),
    cardBorderRadius: csOf('.card', 'borderRadius'),
    cardPaddedPadding: csOf('.card.card-padded', 'padding'),
    btnBorderRadius: csOf('.btn', 'borderRadius'),
    btnHeight: csOf('.btn', 'height'),
    badgeBorderRadius: csOf('.badge:not(.badge-test)', 'borderRadius'),
    testBadgeRadius: csOf('.badge-test', 'borderTopLeftRadius'),
    testBadgeHeight: csOf('.badge-test', 'height'),
    tableShellBorderRadius: csOf('.table-shell', 'borderRadius'),
    inputBg: csOf('.input, .select-trigger', 'backgroundColor'),
    colorScheme: getComputedStyle(document.documentElement).colorScheme,
  }

  // No ErrorBoundary & no blank screen
  const bodyText = document.body ? document.body.innerText || '' : ''
  const errorBoundary = bodyText.indexOf('当前模块显示出现异常') !== -1
  const bodyScrollWidth = document.documentElement.scrollWidth
  const innerWidth = window.innerWidth

  return {
    htmlDataTheme: document.documentElement.getAttribute('data-theme'),
    tokens,
    flexGapBrokenCount,
    flexGapSamples,
    checkedTexts,
    skippedDisabledTexts,
    contrastFails: contrastFails.slice(0, 60),
    contrastFailCount: contrastFails.length,
    largeLightBlocksInDark: largeLightBlocksInDark.slice(0, 30),
    largeLightBlockCount: largeLightBlocksInDark.length,
    errorBoundary,
    bodyTextLength: bodyText.trim().length,
    bodyScrollWidth,
    innerWidth,
    horizontalOverflow: bodyScrollWidth > innerWidth + 2,
  }
}

function diffPngBuffers(fileA, fileB) {
  const a = PNG.sync.read(fs.readFileSync(fileA))
  const b = PNG.sync.read(fs.readFileSync(fileB))
  if (a.width !== b.width || a.height !== b.height) {
    return { sizeMismatch: true, baselineSize: [b.width, b.height], currentSize: [a.width, a.height], diffPixels: -1, diffRatio: 1 }
  }
  const d1 = a.data, d2 = b.data
  let diff = 0
  const total = a.width * a.height
  const tol = 12
  for (let i = 0; i < d1.length; i += 4) {
    const dr = Math.abs(d1[i] - d2[i])
    const dg = Math.abs(d1[i + 1] - d2[i + 1])
    const db = Math.abs(d1[i + 2] - d2[i + 2])
    const da = Math.abs(d1[i + 3] - d2[i + 3])
    if (Math.max(dr, dg, db, da) > tol) diff++
  }
  return { sizeMismatch: false, diffPixels: diff, totalPixels: total, diffRatio: Number((diff / total).toFixed(6)) }
}

async function preparePage(h, routeOrFullUrl, theme, setupAction) {
  const { page } = h
  // Ensure localStorage theme preference set on origin BEFORE navigation so theme-init.js applies synchronously
  await page.goto(h.inst.baseUrl + '/login', { waitUntil: 'domcontentloaded', timeout: 30000 })
  await page.evaluate((t) => { localStorage.setItem('docnum.theme', t) }, theme)
  await page.goto(routeOrFullUrl.indexOf('http') === 0 ? routeOrFullUrl : h.inst.baseUrl + routeOrFullUrl, { waitUntil: 'networkidle0', timeout: 60000 })
  // Freeze only animations/transitions/caret for deterministic screenshots (zero color/layout change)
  await page.addStyleTag({
    content: '*,*::before,*::after{animation-duration:0s!important;animation-delay:0s!important;transition-duration:0s!important;transition-delay:0s!important;caret-color:transparent!important;}',
  }).catch(() => {})
  await page.waitForFunction(() => document.querySelectorAll('.skeleton').length === 0, { timeout: 20000 }).catch(() => {})
  if (setupAction) await setupAction(h)
  await sleep(650)
}

const servers = []
let browser = null

async function main() {
  const startedAt = new Date().toISOString()
  const launched = await launchChrome84(['--force-color-profile=srgb'])
  browser = launched.browser
  console.log('[visual] 浏览器：' + launched.version)

  const inst = await startServer({ name: 'visual-main', enableSeed: true })
  servers.push(inst)
  // Fresh separate uninitialized instance ONLY for /setup screenshot
  const setupInst = await startServer({ name: 'visual-setup-only', enableSeed: false })
  servers.push(setupInst)

  // Initialize main instance via real POST /setup API
  const setupR = await api(inst, '', 'POST', '/setup', { token: inst.setupToken, username: 'admin', displayName: '系统管理员', password: PASSWORD })
  assert(setupR.status === 200 || setupR.status === 201, 'visual 实例 POST /setup 初始化成功 HTTP ' + setupR.status)
  const adminToken = setupR.data.token || (await loginApi(inst, 'admin', PASSWORD)).token
  const rich = await seedRichData(inst, adminToken)
  const toolExe = buildTestdataTool()
  const fixDir = path.join(ARTIFACTS_DIR, 'testdata')
  runTestdataTool(toolExe, ['-mode', 'gen', '-out', fixDir, '-ws', '办公室', '-existing', 'admin', '-prefix', '粤公〔2024〕', '-suffix', '号'])

  const pagesDef = [
    { slug: '01-setup', name: '首次初始化 /setup', instTarget: setupInst, route: setupInst.setupUrl, isLoggedIn: false },
    { slug: '02-login', name: '登录页 /login', route: '/login', isLoggedIn: false },
    { slug: '03-apply', name: '申请文号 /apply', route: '/apply', isLoggedIn: true },
    { slug: '04-my', name: '我的申请 /my', route: '/my', isLoggedIn: true },
    { slug: '05-review', name: '审核管理 /review', route: '/review', isLoggedIn: true },
    { slug: '06-templates', name: '模板管理 /templates', route: '/templates', isLoggedIn: true },
    {
      slug: '07-history-import',
      name: '历史导入 /imports/history（含非弹窗预览卡）',
      route: '/imports/history',
      isLoggedIn: true,
      afterLoad: async (h) => {
        await h.selectByLabel('目标模板', '历史补录模板')
        await sleep(200)
        const input = await h.page.$('[data-testid="history-file-input"]')
        await input.uploadFile(path.join(fixDir, 'history-patch-101.xlsx'))
        await h.clickSel('[data-testid="history-preview-btn"]')
        await h.page.waitForSelector('[data-testid="history-preview-card"]', { visible: true, timeout: 30000 })
        await sleep(300)
        // Scroll so preview summary + top of form visible nicely at top
        await h.page.evaluate(() => window.scrollTo(0, 0))
      },
    },
    { slug: '08-numbers', name: '号池看板 /numbers', route: '/numbers', isLoggedIn: true },
    { slug: '09-export', name: '记录导出 /exports', route: '/exports', isLoggedIn: true },
    { slug: '10-workspace-members', name: '工作区成员 /workspaces/{id}/members', route: '/workspaces/' + rich.wsOffice + '/members', isLoggedIn: true },
    { slug: '11-admin-users', name: '用户管理 /admin/users', route: '/admin/users', isLoggedIn: true },
    { slug: '12-admin-workspaces', name: '工作区管理 /admin/workspaces', route: '/admin/workspaces', isLoggedIn: true },
    { slug: '13-admin-audit', name: '审计日志与备份 /admin/audit', route: '/admin/audit', isLoggedIn: true },
    { slug: '14-admin-seed', name: '测试数据生成 /admin/seed', route: '/admin/seed', isLoggedIn: true },
    { slug: '15-settings', name: '个人设置 /settings', route: '/settings', isLoggedIn: true },
  ]

  const shotH = await createTrackedPage(browser, inst, { label: 'visual-shots', viewport: { width: 1500, height: 940 } })
  const loginH = await createTrackedPage(browser, inst, { label: 'visual-login', viewport: { width: 1500, height: 940 } })
  const setupH = await createTrackedPage(browser, setupInst, { label: 'visual-setup', viewport: { width: 1500, height: 940 } })
  await shotH.page.evaluateOnNewDocument((t) => { localStorage.setItem('docnum.token', t) }, adminToken)

  const perPageResults = []
  let allContrastPass = true
  let allDarkSurfacePass = true
  let allThemePersistPass = true
  let allTokenPass = true
  let allNoErrorBoundary = true

  for (const def of pagesDef) {
    const h = def.slug === '01-setup' ? setupH : def.slug === '02-login' ? loginH : shotH
    if (h.inst !== (def.instTarget || inst)) h.inst = def.instTarget || inst
    const pageEntry = { slug: def.slug, name: def.name, route: def.route, themes: {} }

    for (const theme of ['light', 'dark']) {
      const fullUrl = def.route.indexOf('http') === 0 ? def.route : (def.instTarget || inst).baseUrl + def.route
      await preparePage(h, fullUrl, theme, def.afterLoad)
      const audit = await h.page.evaluate(auditInPage, theme)
      if (audit.htmlDataTheme !== theme || audit.tokens.colorScheme !== theme) allThemePersistPass = false
      if (audit.contrastFailCount > 0) allContrastPass = false
      if (audit.largeLightBlockCount > 0) allDarkSurfacePass = false
      if (audit.errorBoundary || audit.bodyTextLength < 10 || audit.horizontalOverflow) allNoErrorBoundary = false
      if (audit.flexGapBrokenCount > 0) allTokenPass = false

      // Token check (consistent with CSS token contract)
      const tokenIssues = []
      if (audit.tokens.cardBorderRadius !== '16px') tokenIssues.push('card borderRadius=' + audit.tokens.cardBorderRadius)
      if (audit.tokens.btnBorderRadius !== '8px') tokenIssues.push('btn borderRadius=' + audit.tokens.btnBorderRadius)
      if (audit.tokens.badgeBorderRadius && audit.tokens.badgeBorderRadius !== '6px') tokenIssues.push('badge borderRadius=' + audit.tokens.badgeBorderRadius)
      // 「测试」标记必须是扁宽胶囊：两端全圆 + 低矮
      if (audit.tokens.testBadgeRadius && audit.tokens.testBadgeRadius !== '9999px') tokenIssues.push('test badge borderRadius=' + audit.tokens.testBadgeRadius)
      if (audit.tokens.testBadgeHeight && parseFloat(audit.tokens.testBadgeHeight) > 20) tokenIssues.push('test badge height=' + audit.tokens.testBadgeHeight)
      // 卡片内的表壳按嵌套规则取 0.5R=8（父卡片 R=16、内间距 16、描边 1 → d=17）
      if (audit.tokens.tableShellBorderRadius && audit.tokens.tableShellBorderRadius !== '8px') tokenIssues.push('table-shell borderRadius=' + audit.tokens.tableShellBorderRadius)
      // 卡片内距全局统一为 16px
      if (audit.tokens.cardPaddedPadding && audit.tokens.cardPaddedPadding.replace(/\s+/g, ' ') !== '16px') tokenIssues.push('card-padded padding=' + audit.tokens.cardPaddedPadding)
      const rootR = audit.tokens.rootRadii
      const rootS = audit.tokens.rootSpacings
      if (JSON.stringify(rootR) !== JSON.stringify(['4px', '6px', '8px', '12px', '16px', '20px'])) tokenIssues.push('root radius tokens=' + rootR.join(','))
      if (JSON.stringify(rootS) !== JSON.stringify(['4px', '8px', '12px', '16px', '20px', '24px', '32px', '40px'])) tokenIssues.push('root spacing tokens=' + rootS.join(','))
      if (tokenIssues.length > 0) allTokenPass = false

      // Chrome 84 headless captureBeyondViewport keeps layout viewport at 940px and leaves
      // fixed-position / below-fold paint regions blank below 940px. Resize viewport to full
      // content height so 100% of pixels are genuinely laid out and painted, then restore 1500x940.
      await h.page.mouse.move(4, 4)
      await h.page.evaluate(() => window.scrollTo(0, 0))
      const fullH = await h.page.evaluate(() => Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0))
      const vpH = Math.max(940, Math.min(3200, Math.ceil(fullH)))
      await h.page.setViewport({ width: 1500, height: vpH })
      await sleep(180)
      const realH = await h.page.evaluate(() => Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0))
      if (Math.ceil(realH) > vpH) {
        await h.page.setViewport({ width: 1500, height: Math.min(3400, Math.ceil(realH)) })
        await sleep(120)
      }
      const fileName = def.slug + '-' + theme + '.png'
      const outPath = path.join(SHOT_DIR, fileName)
      await h.page.screenshot({ path: outPath, fullPage: false })
      await h.page.setViewport({ width: 1500, height: 940 })

      pageEntry.themes[theme] = {
        screenshot: 'docs/screenshots/' + fileName,
        audit,
        tokenIssues,
        modalBackdropCount: await h.page.$$eval('.modal-backdrop', (els) => els.filter((e) => e.getClientRects().length > 0).length),
      }
      console.log(`[visual] ${fileName} 已保存：对比度检查文本 ${audit.checkedTexts} 处，不达标 ${audit.contrastFailCount}，深色浅色块 ${audit.largeLightBlockCount}，令牌问题 ${tokenIssues.length}`)
      if (audit.contrastFails && audit.contrastFails.length) console.log('  [contrastFails]', JSON.stringify(audit.contrastFails.slice(0, 8)))
      if (audit.largeLightBlocksInDark && audit.largeLightBlocksInDark.length) console.log('  [largeLightBlocksInDark]', JSON.stringify(audit.largeLightBlocksInDark.slice(0, 5)))
    }
    perPageResults.push(pageEntry)
  }

  // Theme persistence & FOUC-free first-frame check (reload and inspect html[data-theme] before app mount)
  await shotH.page.goto(inst.baseUrl + '/login', { waitUntil: 'domcontentloaded' })
  await shotH.page.evaluate(() => localStorage.setItem('docnum.theme', 'dark'))
  await shotH.page.goto(inst.baseUrl + '/my', { waitUntil: 'domcontentloaded' })
  const firstFrameDark = await shotH.page.evaluate(() => ({
    dataTheme: document.documentElement.getAttribute('data-theme'),
    colorScheme: getComputedStyle(document.documentElement).colorScheme,
  }))
  // 外观模式切换统一收敛到「设置」浮层内（顶栏不再单独放置深色模式开关）
  await shotH.page.goto(inst.baseUrl + '/apply', { waitUntil: 'networkidle0' })
  await shotH.clickSel('[data-testid="settings-entry"]')
  await shotH.waitSel('[data-testid="settings-popover"]', 8000)
  await sleep(250)
  const themeCycleObserved = []
  themeCycleObserved.push(await shotH.page.evaluate(() => ({ ls: localStorage.getItem('docnum.theme'), attr: document.documentElement.getAttribute('data-theme') })))
  await shotH.clickSel('[data-accent-mode="system"]')
  await sleep(250)
  themeCycleObserved.push(await shotH.page.evaluate(() => ({ ls: localStorage.getItem('docnum.theme'), attr: document.documentElement.getAttribute('data-theme') })))
  await shotH.page.reload({ waitUntil: 'networkidle0' })
  const afterToggleReload = await shotH.page.evaluate(() => {
    const mqlDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches
    return {
      ls: localStorage.getItem('docnum.theme'),
      mode: document.documentElement.getAttribute('data-theme-mode'),
      attr: document.documentElement.getAttribute('data-theme'),
      expectedResolved: mqlDark ? 'dark' : 'light',
    }
  })
  const persistenceOk =
    firstFrameDark.dataTheme === 'dark' &&
    firstFrameDark.colorScheme === 'dark' &&
    themeCycleObserved[0].ls === 'dark' &&
    afterToggleReload.ls === 'system' &&
    afterToggleReload.mode === 'system' &&
    afterToggleReload.attr === afterToggleReload.expectedResolved
  if (!persistenceOk) allThemePersistPass = false

  // Close setup-only instance now
  await stopServer(setupInst)

  // Baseline creation + pixel-diff comparison
  const baselineResults = []
  let baselineCreatedCount = 0
  for (const p of pagesDef) {
    for (const theme of ['light', 'dark']) {
      const fileName = p.slug + '-' + theme + '.png'
      const curPath = path.join(SHOT_DIR, fileName)
      const basePath = path.join(BASELINE_DIR, fileName)
      const exists = fs.existsSync(basePath)
      if (!exists || UPDATE_BASELINE) {
        fs.copyFileSync(curPath, basePath)
        baselineCreatedCount++
      }
      const cmp = diffPngBuffers(curPath, basePath)
      // Allow up to 5% dynamic pixel difference (timestamps / row ordering timestamps) when baseline pre-existed
      const pass = cmp.diffRatio <= 0.05
      baselineResults.push({ file: 'tests/visual-baseline/' + fileName, baselinePreExisting: exists && !UPDATE_BASELINE, ...cmp, thresholdRatio: 0.05, pass })
    }
  }

  // Global runtime health: cross-origin = 0, failed static requests = 0, console errors = 0
  let externalRequests = []
  let failedRequests = []
  let consoleErrors = []
  let pageErrors = []
  for (const h of allPageHelpers) {
    externalRequests = externalRequests.concat(h.track.externalRequests)
    failedRequests = failedRequests.concat((h.track.requestFailed || []).filter((r) => String(r.error || '').indexOf('ERR_ABORTED') === -1).map((r) => r.url + ' -> ' + r.error))
    consoleErrors = consoleErrors.concat(h.track.consoleErrors)
    pageErrors = pageErrors.concat(h.track.pageErrors)
  }
  externalRequests = Array.from(new Set(externalRequests))

  const report = {
    startedAt,
    finishedAt: new Date().toISOString(),
    browserVersion: launched.version,
    browserExecutable: launched.executablePath,
    viewport: { width: 1500, height: 940 },
    pageCount: pagesDef.length,
    screenshotCount: pagesDef.length * 2,
    pages: perPageResults,
    themePersistence: { ok: persistenceOk, firstFrameDark, themeCycleObserved, afterToggleReload },
    summary: {
      allContrastAtLeast4_5: allContrastPass,
      darkNoLargeLightBlocks: allDarkSurfacePass,
      themePersistenceAndNoFlash: allThemePersistPass,
      designTokensConsistent: allTokenPass,
      noErrorBoundaryOrBlankOrHorizontalOverflow: allNoErrorBoundary,
      baselineCreatedCount,
      baselineComparisonsAllPass: baselineResults.every((b) => b.pass),
      baselinePreExistingComparedCount: baselineResults.filter((b) => b.baselinePreExisting).length,
    },
    baselineResults,
    runtimeHealth: { externalRequests, externalRequestCount: externalRequests.length, failedRequests, consoleErrors, pageErrors },
  }
  report.ok =
    report.summary.allContrastAtLeast4_5 &&
    report.summary.darkNoLargeLightBlocks &&
    report.summary.themePersistenceAndNoFlash &&
    report.summary.designTokensConsistent &&
    report.summary.noErrorBoundaryOrBlankOrHorizontalOverflow &&
    report.summary.baselineComparisonsAllPass &&
    externalRequests.length === 0 &&
    failedRequests.length === 0 &&
    consoleErrors.length === 0 &&
    pageErrors.length === 0

  fs.writeFileSync(path.join(ARTIFACTS_DIR, 'visual-report.json'), JSON.stringify(report, null, 2), 'utf8')
  console.log('\n[visual] 汇总 ok =', report.ok, JSON.stringify(report.summary))
  if (!report.summary.allContrastAtLeast4_5) {
    for (const pe of perPageResults) {
      for (const t of ['light', 'dark']) {
        if (pe.themes[t].audit.contrastFailCount > 0) {
          console.log(`  对比度不达标 [${pe.slug}-${t}] (${pe.themes[t].audit.contrastFailCount} 处) 前 8 条：`, JSON.stringify(pe.themes[t].audit.contrastFails.slice(0, 8)))
        }
      }
    }
  }
  if (!report.summary.darkNoLargeLightBlocks) {
    for (const pe of perPageResults) {
      if (pe.themes.dark.audit.largeLightBlockCount > 0) console.log(`  深色浅色块 [${pe.slug}]：`, JSON.stringify(pe.themes.dark.audit.largeLightBlocksInDark.slice(0, 5)))
    }
  }
  if (failedRequests.length) console.log('  failedRequests：', failedRequests.slice(0, 10))
  if (consoleErrors.length) console.log('  consoleErrors：', consoleErrors.slice(0, 10))
  if (pageErrors.length) console.log('  pageErrors：', pageErrors.slice(0, 10))

  await browser.close()
  for (const s of servers) { try { await stopServer(s) } catch {} }
  process.exit(report.ok ? 0 : 1)
}

main().catch(async (err) => {
  console.error('[visual] 执行失败：', err && err.stack ? err.stack : err)
  try {
    fs.writeFileSync(path.join(ARTIFACTS_DIR, 'visual-report.json'), JSON.stringify({ ok: false, fatalError: String(err && err.stack ? err.stack : err) }, null, 2), 'utf8')
  } catch {}
  if (browser) { try { await browser.close() } catch {} }
  for (const s of servers) { try { await stopServer(s) } catch {} }
  process.exit(1)
})
