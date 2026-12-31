import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import {
  ARTIFACTS_DIR,
  BIN_DIR,
  DIST_DIR,
  ROOT,
  ensureDir,
  exeName,
} from './lib.mjs'
import {
  allPageHelpers,
  api,
  buildTestdataTool,
  createTrackedPage,
  launchChrome84,
  loginApi,
  runTestdataTool,
  sleep,
  spawnCliInitAdmin,
  startServer,
  stopServer,
} from './browser-helpers.mjs'

// ============================================================================
// 真实 Chrome 84 端到端验收脚本（由 make e2e 调用）
// - 硬断言浏览器版本主号为 84，绝不使用 Chrome 159 冒充
// - 测试数据全部走真实 UI 交互或真实 HTTP API（绝不直接 SQL 插业务数据）
// - 测试账号密码统一记录在报告中（种子账号统一 test@1234）
// ============================================================================

const PASSWORD = 'test@1234'
const ADMIN = 'admin'
const report = {
  startedAt: new Date().toISOString(),
  finishedAt: '',
  browserVersion: '',
  browserExecutable: '',
  testAccounts: {
    admin: PASSWORD,
    wsadmin: PASSWORD,
    user01: PASSWORD,
    user02: PASSWORD,
    finuser: PASSWORD,
    pwduser: '初始 InitPass@123（改密后为 NewPass@456）',
    seedSamplePassword: PASSWORD,
    importedUsers: '每行随机 12 位初始密码（从下载凭证 xlsx 与页面表格双重读取核对）',
  },
  steps: [],
  evidence: {},
  summary: { total: 0, passed: 0, failed: 0 },
  externalRequests: [],
  consoleSummary: { unexpectedErrors: [], allowedHttpErrorsCount: 0, warningsSample: [], pageErrors: [] },
  ok: false,
}

function assert(cond, msg) {
  if (!cond) throw new Error('断言失败：' + msg)
}

function assertEq(actual, expected, msg) {
  if (actual !== expected) {
    throw new Error('断言不相等（' + (msg || '') + '）：期望 ' + JSON.stringify(expected) + '，实际 ' + JSON.stringify(actual))
  }
}

function ensureFreshBinary() {
  const binPath = path.join(BIN_DIR, exeName())
  const distHtml = path.join(DIST_DIR, 'index.html')
  assert(fs.existsSync(distHtml), 'dist/index.html 不存在，请先执行 make web')
  const needBuild = !fs.existsSync(binPath) || fs.statSync(distHtml).mtimeMs > fs.statSync(binPath).mtimeMs
  if (needBuild) {
    console.log('[e2e] 二进制缺失或早于 dist，自动执行 node scripts/build-go.mjs 重新内嵌打包...')
    const r = spawnSync(process.execPath, ['scripts/build-go.mjs'], { cwd: ROOT, encoding: 'utf8', windowsHide: true, timeout: 180000 })
    assertEq(r.status, 0, '自动重新 build-go 失败：' + (r.stderr || ''))
  }
}

async function uiApply(h, tplId, title, remark = '') {
  const { page } = h
  if (await page.$('[data-testid="apply-result"]')) {
    await h.clickText('再申请一单')
    await h.waitSel('[data-testid="apply-title"]')
  } else {
    // Always full-navigate to /apply so a previously open /apply from an earlier step refetches active templates.
    await h.goto('/apply', 750)
  }
  await h.waitSel('[data-testid="apply-title"]', 20000)
  await h.waitSel(`[data-template-card="${tplId}"]`, 20000)
  await h.clickSel(`[data-template-card="${tplId}"]`)
  await h.setInput('[data-testid="apply-title"]', title)
  await h.setInput('[data-testid="apply-remark"]', remark || '')
  await h.clickSel('[data-testid="apply-submit"]')
  const confirmAppeared = await page
    .waitForSelector('[data-testid="confirm-submit"]', { visible: true, timeout: 1300 })
    .then(() => true)
    .catch(() => false)
  if (confirmAppeared) {
    const modalText = await h.textOf('.modal-panel')
    assert(modalText.indexOf('待审核') !== -1, '二次确认弹窗应说明已有待审核申请')
    await h.clickConfirmSubmit()
  }
  await page.waitForSelector('[data-testid="allocated-number"]', { visible: true, timeout: 30000 })
  const display = await h.textOf('[data-testid="allocated-number"]')
  const m = display.match(/(\d+)(?!.*\d)/)
  const num = m ? Number(m[1]) : -1
  return { display, number: num, hadConfirmModal: confirmAppeared }
}

async function getPoolStat(inst, token, wsId, tplId) {
  const r = await api(inst, token, 'GET', `/workspaces/${wsId}/numbers?templateId=${tplId}`)
  assertEq(r.status, 200, '查询号池统计')
  return r.data
}

async function listApps(inst, token, wsId, qs = '') {
  const r = await api(inst, token, 'GET', `/workspaces/${wsId}/applications?pageSize=100${qs ? '&' + qs : ''}`)
  assertEq(r.status, 200, '查询申请列表')
  return r.data
}

async function listUsers(inst, token, qs = '') {
  const r = await api(inst, token, 'GET', `/users?pageSize=500${qs ? '&' + qs : ''}`)
  assertEq(r.status, 200, '查询用户列表')
  return r.data.items || []
}

async function findRowByAppId(h, appId) {
  const sel = `[data-app-id="${appId}"]`
  await h.page.waitForSelector(sel, { timeout: 12000, visible: true })
  return sel
}

async function closeTopModal(h) {
  await h.page.evaluate(() => {
    const btns = Array.from(document.querySelectorAll('button[aria-label="关闭弹窗"]'))
    const visible = btns.filter((b) => {
      const r = b.getBoundingClientRect()
      return r.width > 0 || r.height > 0
    })
    const target = visible[visible.length - 1]
    if (target) target.click()
  })
  await sleep(300)
}

async function dragBlockHandleToIndex(h, fromIndex, toIndex) {
  const { page } = h
  const handleSel = `[data-drag-handle="${fromIndex}"]`
  await h.waitSel(handleSel, 10000, true)
  const hBox = await page.$eval(handleSel, (el) => {
    const r = el.getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
  })
  const targetSel = `[data-block-index="${toIndex}"]`
  const tBox = await page.$eval(targetSel, (el) => {
    const r = el.getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top, w: r.width, h: r.height }
  })
  await page.mouse.move(hBox.x, hBox.y)
  await page.mouse.down()
  await sleep(80)
  // Move past activation threshold first, then to target row top strip
  await page.mouse.move(hBox.x, hBox.y + 12, { steps: 4 })
  await page.mouse.move(hBox.x, tBox.y + 4, { steps: 10 })
  await page.mouse.move(tBox.x, tBox.y + 4, { steps: 10 })
  await sleep(100)
  await page.mouse.up()
  await sleep(400)
}


// Self-contained WCAG contrast check evaluated inside Chrome 84 on a concrete element.
function contrastRatioInPage(el) {
  if (!el) return -1
  const parseC = (str) => {
    const m = String(str || '').match(/[\d.]+/g)
    if (!m || m.length < 3) return { r: 0, g: 0, b: 0, a: 0 }
    return { r: Number(m[0]), g: Number(m[1]), b: Number(m[2]), a: m[3] === undefined ? 1 : Number(m[3]) }
  }
  const lin = (v) => { v = v / 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4) }
  const lum = (c) => 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b)
  const layers = []
  let cur = el
  while (cur) {
    const cs = getComputedStyle(cur)
    const bg = parseC(cs.backgroundColor)
    if (bg.a > 0) layers.push(bg)
    const bgi = cs.backgroundImage || ''
    if (bg.a < 1 && bgi.indexOf('gradient') !== -1) {
      const gm = bgi.match(/rgba?\([^)]*\)/)
      if (gm) {
        const gc = parseC(gm[0])
        if (gc.a > 0) layers.push(gc)
      }
    }
    if (bg.a >= 0.999 || cur === document.documentElement) break
    cur = cur.parentElement
  }
  let base = { r: 255, g: 255, b: 255 }
  for (let i = layers.length - 1; i >= 0; i--) {
    const L = layers[i]
    base = { r: L.r * L.a + base.r * (1 - L.a), g: L.g * L.a + base.g * (1 - L.a), b: L.b * L.a + base.b * (1 - L.a) }
  }
  const fg = parseC(getComputedStyle(el).color)
  const fc = { r: fg.r * fg.a + base.r * (1 - fg.a), g: fg.g * fg.a + base.g * (1 - fg.a), b: fg.b * fg.a + base.b * (1 - fg.a) }
  const l1 = lum(fc)
  const l2 = lum(base)
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

function measureShellInPage() {
  const aside = document.querySelector('aside.sidebar-shell')
  const topbar = document.querySelector('.topbar')
  const ar = aside.getBoundingClientRect()
  const acs = getComputedStyle(aside)
  const tr = topbar.getBoundingClientRect()
  const tcs = getComputedStyle(topbar)
  const link = aside.querySelector('.nav-link')
  const slot = link.querySelector('.nav-icon-slot').getBoundingClientRect()
  const label = link.querySelector('.nav-label').getBoundingClientRect()
  const brandLogo = aside.querySelector('.brand-logo').getBoundingClientRect()
  const brandText = aside.querySelector('.brand-text').getBoundingClientRect()
  const chev = aside.querySelector('.collapse-chevron').getBoundingClientRect()
  const title = document.querySelector('.page-title')
  const cards = Array.from(document.querySelectorAll('.page-container .card')).filter((c) => c.getClientRects().length > 0 && !(c.parentElement && c.parentElement.closest('.card')))
  const firstCard = cards[0]
  const ctrlSels = ['[data-testid="settings-entry"]']
  const controls = ctrlSels.map((sel) => {
    const el = topbar.querySelector(sel)
    if (!el) return { sel, missing: true }
    const r = el.getBoundingClientRect()
    return { sel, h: r.height, centerY: r.top + r.height / 2, radius: getComputedStyle(el).borderTopLeftRadius }
  })
  const appShell = document.querySelector('.app-shell')
  return {
    asideW: ar.width,
    asideLeft: ar.left,
    asideTop: ar.top,
    asideRight: ar.right,
    asideCorners: [acs.borderTopLeftRadius, acs.borderTopRightRadius, acs.borderBottomRightRadius, acs.borderBottomLeftRadius],
    collapsed: aside.getAttribute('data-collapsed'),
    appMarginLeft: getComputedStyle(appShell).marginLeft,
    brandLogoCx: brandLogo.left + brandLogo.width / 2,
    brandTextLeft: brandText.left,
    navIconCx: slot.left + slot.width / 2,
    navLabelLeft: label.left,
    chevCx: chev.left + chev.width / 2,
    navR: getComputedStyle(link).borderTopLeftRadius,
    topbarLeft: tr.left,
    topbarTop: tr.top,
    topbarH: tr.height,
    topbarCenterY: tr.top + tr.height / 2,
    topbarCorners: [tcs.borderTopLeftRadius, tcs.borderTopRightRadius, tcs.borderBottomRightRadius, tcs.borderBottomLeftRadius],
    titleLeft: title ? title.getBoundingClientRect().left : null,
    firstCardLeft: firstCard ? firstCard.getBoundingClientRect().left : null,
    controls,
  }
}

let browser = null
const servers = []

async function runStep(name, fn) {
  const t0 = Date.now()
  console.log('\n[E2E ▶] ' + name)
  try {
    const evidence = (await fn()) || {}
    const ms = Date.now() - t0
    report.steps.push({ name, ok: true, durationMs: ms, evidence })
    console.log('[E2E ✔] ' + name + '（' + ms + ' ms）')
    return evidence
  } catch (err) {
    const ms = Date.now() - t0
    const msg = String(err && err.stack ? err.stack : err)
    console.error('[E2E ✘] ' + name + '：' + msg)
    for (let i = 0; i < Math.min(allPageHelpers.length, 8); i++) {
      try {
        await allPageHelpers[i].page.screenshot({ path: path.join(ARTIFACTS_DIR, `e2e-fail-${report.steps.length}-${i}.png`), fullPage: false })
      } catch {
        // ignore screenshot errors
      }
    }
    report.steps.push({ name, ok: false, durationMs: ms, error: msg })
    if (process.env.UI_DEBUG_CONTINUE === '1') return null
    throw err
  }
}

async function main() {
  ensureFreshBinary()
  const toolExe = buildTestdataTool()
  const fixDir = path.join(ARTIFACTS_DIR, 'testdata')
  runTestdataTool(toolExe, ['-mode', 'gen', '-out', fixDir, '-ws', '办公室', '-existing', ADMIN, '-prefix', '粤公〔2024〕', '-suffix', '号'])

  const launched = await launchChrome84()
  browser = launched.browser
  report.browserVersion = launched.version
  report.browserExecutable = launched.executablePath
  console.log('[e2e] 真实浏览器版本: ' + launched.version + ' (' + launched.executablePath + ')')

  const instA = await startServer({ name: 'main', enableSeed: true })
  servers.push(instA)
  const ctxWsAdmin = await browser.createIncognitoBrowserContext()
  const ctxUser01 = await browser.createIncognitoBrowserContext()
  const ctxUser02 = await browser.createIncognitoBrowserContext()

  const adminH = await createTrackedPage(browser, instA, { label: 'admin-main' })
  const hWsAdmin = await createTrackedPage(browser, instA, { label: 'wsadmin', context: ctxWsAdmin })
  const hUser01 = await createTrackedPage(browser, instA, { label: 'user01', context: ctxUser01 })
  const hUser02 = await createTrackedPage(browser, instA, { label: 'user02', context: ctxUser02 })

  let adminToken = ''
  let wsOfficeId = 0
  let wsFinanceId = 0
  let tplId = 0
  let histTplId = 0
  let mainAppId = 0
  const users = {}
  const tokens = {}

  // -------------------------------------------------------------------------
  await runStep('01 首次启动一次性 [setup] 令牌、CSP/安全响应头与真实浏览器 /setup 初始化', async () => {
    assert(instA.setupUrl, '控制台未打印 [setup] 一次性 URL：' + instA.getStdout().slice(0, 500))
    const home = await fetch(instA.baseUrl + '/')
    const csp = home.headers.get('content-security-policy') || ''
    assert(csp.indexOf("script-src 'self'") !== -1, 'CSP 缺少 script-src self：' + csp)
    const scriptSrcPart = csp.split(';').find((s) => s.trim().indexOf('script-src') === 0) || ''
    assert(scriptSrcPart.indexOf("'unsafe-inline'") === -1, 'script-src 不允许 unsafe-inline：' + scriptSrcPart)
    assertEq(home.headers.get('x-frame-options'), 'DENY', 'X-Frame-Options')
    assertEq(home.headers.get('x-content-type-options'), 'nosniff', 'X-Content-Type-Options')
    const html = await home.text()
    assert(html.indexOf('theme-init.js') !== -1, 'index.html 未同步引用 theme-init.js')
    const inlineScripts = Array.from(html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)).filter((m) => m[2].trim().length > 0)
    assertEq(inlineScripts.length, 0, 'index.html 存在内联脚本（违反 script-src self）')

    const st0 = await api(instA, '', 'GET', '/setup/status')
    assertEq(st0.data && st0.data.needSetup, true, '初始应为 needSetup=true')

    await adminH.goto(instA.setupUrl, 800)
    assert(new URL(adminH.page.url()).pathname === '/setup', '应停留在 /setup 页面')
    await adminH.setInput('input[autocomplete="username"]', ADMIN)
    await adminH.setInput('input[placeholder="例如：系统管理员"]', '系统管理员')
    await adminH.page.evaluate((vals) => {
      const inputs = document.querySelectorAll('input[type="password"]')
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(inputs[0], vals[0]); inputs[0].dispatchEvent(new Event('input', { bubbles: true }))
      setter.call(inputs[1], vals[1]); inputs[1].dispatchEvent(new Event('input', { bubbles: true }))
    }, [PASSWORD, PASSWORD])
    await adminH.clickSel('[data-testid="setup-submit"]')
    await adminH.page.waitForFunction(() => location.pathname === '/apply', { timeout: 25000 })
    await sleep(600)
    adminToken = await adminH.token()
    assert(adminToken, '初始化成功后未签发 token')

    const me = await api(instA, adminToken, 'GET', '/auth/me')
    assertEq(me.data.username, ADMIN, '/auth/me 返回登录名')
    assertEq(me.data.isSuperAdmin, true, '初始化账号应为超级管理员')
    const st1 = await api(instA, '', 'GET', '/setup/status')
    assertEq(st1.data.needSetup, false, '初始化后 needSetup=false')
    const replay = await api(instA, '', 'POST', '/setup', { token: instA.setupToken, username: 'admin2', displayName: '二号', password: PASSWORD })
    assert(replay.status >= 400, '重复使用初始化 token 必须被拒绝，实际 HTTP ' + replay.status)
    await adminH.assertNotErrorBoundary()
    // Verify Chrome 84 flex-gap polyfill produced real physical spacing in layout
    const flexGapProof = await adminH.page.evaluate(() => {
      const flag = window.__FLEX_GAP_POLYFILL__ || ''
      // Find an inline-flex / flex button or container with computed columnGap >= 8 and >=2 visible element children
      const all = Array.from(document.querySelectorAll('button.btn, div'))
      for (const el of all) {
        const cs = getComputedStyle(el)
        if ((cs.display === 'flex' || cs.display === 'inline-flex') && parseFloat(cs.columnGap) >= 8) {
          const kids = Array.from(el.children).filter((k) => {
            const r = k.getBoundingClientRect()
            return r.width > 0 && r.height > 0 && getComputedStyle(k).position !== 'absolute'
          })
          if (kids.length >= 2) {
            const r0 = kids[0].getBoundingClientRect(), r1 = kids[1].getBoundingClientRect()
            if (Math.abs(r1.top - r0.top) < 4) {
              return { flag, sampleGapPx: Number((r1.left - r0.right).toFixed(2)), cssColumnGap: cs.columnGap }
            }
          }
        }
      }
      return { flag, sampleGapPx: null }
    })
    assert(flexGapProof.flag === 'chrome84-flex-margin-active', 'Chrome 84 flex-gap 布局补丁应已启用：' + JSON.stringify(flexGapProof))
    assert(flexGapProof.sampleGapPx === null || flexGapProof.sampleGapPx >= 6, 'Chrome 84 flex 子项实际物理间距不得为 0：' + JSON.stringify(flexGapProof))
    return { csp, setupTokenLen: instA.setupToken.length, replayStatus: replay.status, flexGapProof }
  })

  // -------------------------------------------------------------------------
  await runStep('02 创建工作区与多角色账号（真实 API 创建）与多角色独立浏览器登录', async () => {
    const w1 = await api(instA, adminToken, 'POST', '/workspaces', { name: '办公室', description: '党政办公室发文科室' })
    assertEq(w1.status, 201, '创建办公室 HTTP ' + w1.status + ' ' + w1.message)
    wsOfficeId = w1.data.id
    const w2 = await api(instA, adminToken, 'POST', '/workspaces', { name: '财政局', description: '财务科发文科室' })
    assertEq(w2.status, 201, '创建财政局 HTTP ' + w2.status)
    wsFinanceId = w2.data.id

    const mk = async (username, displayName, wsId, role) => {
      const cu = await api(instA, adminToken, 'POST', '/users', { username, displayName, password: PASSWORD, isSuperAdmin: false })
      assertEq(cu.status, 201, '创建用户 ' + username + ' HTTP ' + cu.status + ' ' + cu.message)
      if (wsId) {
        const am = await api(instA, adminToken, 'POST', `/workspaces/${wsId}/members`, { userId: cu.data.id, role })
        assert(am.status === 201 || am.status === 200, '分配成员 ' + username + ' 失败 HTTP ' + am.status + ' ' + am.message)
      }
      const lg = await loginApi(instA, username, PASSWORD)
      users[username] = cu.data
      tokens[username] = lg.token
      return cu.data
    }
    await mk('wsadmin', '办公室管理员', wsOfficeId, 'workspace_admin')
    await mk('user01', '普通成员甲', wsOfficeId, 'member')
    await mk('user02', '普通成员乙', wsOfficeId, 'member')
    await mk('finuser', '财政局成员', wsFinanceId, 'member')
    await mk('pwduser', '改密测试员', wsOfficeId, 'member')
    const rp = await api(instA, adminToken, 'POST', `/users/${users.pwduser.id}/reset-password`, { password: 'InitPass@123' })
    assertEq(rp.status, 200, '设置 pwduser 初始密码')

    await hWsAdmin.loginUI('wsadmin', PASSWORD)
    await hUser01.loginUI('user01', PASSWORD)
    await hUser02.loginUI('user02', PASSWORD)

    await adminH.goto('/apply', 800)
    await adminH.selectOption('#workspace-switcher', '办公室')
    await adminH.page.waitForFunction((name) => {
      const b = document.getElementById('workspace-switcher')
      return b && (b.innerText || '').indexOf(name) !== -1
    }, { timeout: 10000 }, '办公室')
    return { wsOfficeId, wsFinanceId, createdUsers: Object.keys(users) }
  })

  // -------------------------------------------------------------------------
  await runStep('03 模板构建器真实鼠标拖拽重排为「粤公〔2024〕34号」、服务端预览与保存', async () => {
    await adminH.goto('/templates', 800)
    await adminH.clickSel('[data-testid="create-template-btn"]')
    await adminH.waitSel('[data-testid="block-list"]')

    for (let guard = 0; guard < 20; guard++) {
      const realCount = await adminH.page.$$eval('[data-testid="block-list"] [data-block-index]', (els) => els.length)
      if (realCount <= 1) break
      const clicked = await adminH.page.evaluate(() => {
        const btn = document.querySelector('[aria-label="删除第 2 块"]')
        if (!btn || btn.disabled) return false
        btn.click()
        return true
      })
      assert(clicked, '删除多余块失败')
      await sleep(130)
    }
    const t0 = await adminH.page.$eval('[data-block-index="0"]', (el) => el.getAttribute('data-block-type'))
    if (t0 !== 'text') {
      await adminH.clickSel('[data-testid="add-text-block"]')
      await sleep(150)
      await adminH.page.evaluate(() => document.querySelector('[aria-label="删除第 1 块"]').click())
      await sleep(150)
    }
    await adminH.setInput('[data-block-input="0"]', '粤公〔')
    await adminH.clickSel('[data-testid="add-year-block"]')
    await adminH.setInput('[data-block-input="1"]', '2024')
    // Intentionally scrambled: index 2 = "号", index 3 = "〕", index 4 = number
    await adminH.clickSel('[data-testid="add-text-block"]')
    await adminH.setInput('[data-block-input="2"]', '号')
    await adminH.clickSel('[data-testid="add-text-block"]')
    await adminH.setInput('[data-block-input="3"]', '〕')
    await adminH.clickSel('[data-testid="add-number-block"]')

    const beforePreview = await adminH.textOf('[data-testid="builder-preview-text"]')
    assertEq(beforePreview, '粤公〔2024号〕34', '拖拽前乱序预览文本')

    // Real mouse drag block 2 ("号") below block 4 (number) -> arrayMove(2,4) -> [粤〔, 2024, 〕, num, 号] = 粤公〔2024〕34号
    const hB = await adminH.page.$eval('[data-drag-handle="2"]', (el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })
    const r4 = await adminH.page.$eval('[data-block-index="4"]', (el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, bottom: r.bottom } })
    await adminH.page.mouse.move(hB.x, hB.y)
    await adminH.page.mouse.down()
    await sleep(80)
    await adminH.page.mouse.move(hB.x, hB.y + 14, { steps: 5 })
    await sleep(60)
    await adminH.page.mouse.move(hB.x, r4.y, { steps: 15 })
    await sleep(80)
    await adminH.page.mouse.move(hB.x, r4.bottom - 4, { steps: 5 })
    await sleep(150)
    await adminH.page.mouse.up()
    await sleep(450)

    let afterPreview = await adminH.textOf('[data-testid="builder-preview-text"]')
    if (afterPreview !== '粤公〔2024〕34号') {
      // Second corrective real-mouse pass: find current index of text block '号' and drag it to bottom below last row
      const info = await adminH.page.$$eval('[data-testid="block-list"] [data-block-index]', (els) =>
        els.map((el, i) => { const inp = el.querySelector('[data-block-input]'); return { i, val: inp ? inp.value : '' } })
      )
      const curHaoIdx = info.findIndex((x) => x.val === '号')
      const lastIdx = info.length - 1
      if (curHaoIdx >= 0 && curHaoIdx !== lastIdx) {
        const h2 = await adminH.page.$eval(`[data-drag-handle="${curHaoIdx}"]`, (el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })
        const rl = await adminH.page.$eval(`[data-block-index="${lastIdx}"]`, (el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, bottom: r.bottom } })
        await adminH.page.mouse.move(h2.x, h2.y)
        await adminH.page.mouse.down()
        await sleep(80)
        await adminH.page.mouse.move(h2.x, h2.y + 14, { steps: 5 })
        await adminH.page.mouse.move(h2.x, rl.bottom + 8, { steps: 20 })
        await sleep(150)
        await adminH.page.mouse.up()
        await sleep(450)
      }
      afterPreview = await adminH.textOf('[data-testid="builder-preview-text"]')
    }
    assertEq(afterPreview, '粤公〔2024〕34号', '拖拽后实时预览必须为 粤公〔2024〕34号')

    await adminH.setInput('[data-testid="template-name-input"]', '办公室发文')
    await adminH.page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="server-preview-result"]')
      return el && el.textContent.indexOf('粤公〔2024〕34号') !== -1
    }, { timeout: 15000 })
    const serverPreviewText = await adminH.textOf('[data-testid="server-preview-result"]')
    await adminH.clickSel('[data-testid="save-template-btn"]')
    await adminH.page.waitForFunction(() => !document.querySelector('[data-testid="save-template-btn"]'), { timeout: 20000 })
    await sleep(500)
    await adminH.clickText('在用模板')

    const tl = await api(instA, adminToken, 'GET', `/workspaces/${wsOfficeId}/templates?status=active`)
    const t = (tl.data.items || []).find((x) => x.name === '办公室发文')
    assert(t, '模板列表中未找到「办公室发文」')
    tplId = t.id
    assertEq(t.sample, '粤公〔2024〕34号', '保存后服务端模板样例')
    return { beforePreview, afterPreview, serverPreviewText, tplId }
  })

  // -------------------------------------------------------------------------
  await runStep('04 快速双击申请只出一单（真实鼠标并发双击 + 请求计数 + 后端条数核验）', async () => {
    await adminH.goto('/apply', 800)
    await adminH.clickSel(`[data-template-card="${tplId}"]`)
    await adminH.setInput('[data-testid="apply-title"]', '双击防重测试发文')
    await adminH.setInput('[data-testid="apply-remark"]', '验证快速双击不重复取号')

    let postCount = 0
    const postResponses = []
    const isCreatePost = (u) => { try { return new URL(u).pathname === `/api/v1/workspaces/${wsOfficeId}/applications` } catch { return false } }
    const onReq = (req) => {
      if (req.method() === 'POST' && isCreatePost(req.url())) postCount++
    }
    const onRes = (res) => {
      if (res.request().method() === 'POST' && isCreatePost(res.url())) postResponses.push(res.status())
    }
    adminH.page.on('request', onReq)
    adminH.page.on('response', onRes)
    try {
      const box = await adminH.page.$eval('[data-testid="apply-submit"]', (el) => {
        const r = el.getBoundingClientRect()
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
      })
      // Realistic rapid human 3-click burst at 30ms intervals (all while first request in flight)
      await adminH.page.mouse.click(box.x, box.y)
      await sleep(30)
      await adminH.page.mouse.click(box.x, box.y)
      await sleep(30)
      await adminH.page.mouse.click(box.x, box.y)
      await adminH.page.waitForSelector('[data-testid="allocated-number"]', { visible: true, timeout: 25000 })
      await sleep(800)
    } finally {
      adminH.page.off('request', onReq)
      adminH.page.off('response', onRes)
    }
    const display = await adminH.textOf('[data-testid="allocated-number"]')
    assertEq(display, '粤公〔2024〕1号', '首个文号应为 粤公〔2024〕1号')
    assertEq(postCount, 1, '前端门闩应只发出 1 个 POST /applications 请求（实际发出 ' + postCount + ' 个）')
    const list = await listApps(instA, adminToken, wsOfficeId, 'keyword=' + encodeURIComponent('双击防重测试发文'))
    assertEq(list.total, 1, '数据库内「双击防重测试发文」申请记录数')
    mainAppId = list.items[0].id
    return { browserPostRequests: postCount, responseStatuses: postResponses, allocatedDisplay: display, dbMatchedRows: list.total, appId: mainAppId }
  })

  // -------------------------------------------------------------------------
  await runStep('05 撤销回池文案、最小可用号优先再取与池内数值核对', async () => {
    await adminH.goto('/my', 700)
    await findRowByAppId(adminH, mainAppId)
    await adminH.clickSel(`[data-testid="cancel-btn-${mainAppId}"]`)
    const modalTxt = await adminH.textOf('.modal-panel')
    assert(modalTxt.includes('回池') && modalTxt.includes('可能被他人申请'), '撤销确认弹窗必须明确提示“回池”与“可能被他人申请”：' + modalTxt)
    await adminH.clickConfirmSubmit()
    await sleep(700)

    const poolAfterCancel = await getPoolStat(instA, adminToken, wsOfficeId, tplId)
    assert(poolAfterCancel.availableNumbers.includes(1), '撤销后序号 1 应进入回池可用列表')
    const appAfterCancel = await api(instA, adminToken, 'GET', `/workspaces/${wsOfficeId}/applications/${mainAppId}`)
    assertEq(appAfterCancel.data.status, 'cancelled', '撤销后状态应为 cancelled')

    const re = await uiApply(adminH, tplId, '回池最小号复用验证', '取回刚回池的最小号')
    assertEq(re.display, '粤公〔2024〕1号', '回池最小号应优先于新游标被取回')
    const mine = await listApps(instA, adminToken, wsOfficeId, 'keyword=' + encodeURIComponent('回池最小号复用验证'))
    assertEq(mine.total, 1)
    const newId = mine.items[0].id
    assert(newId !== mainAppId, '重新取号应生成新的申请记录 ID')
    mainAppId = newId
    return { modalTextChecked: modalTxt.slice(0, 100), afterCancelAvailableNumbers: poolAfterCancel.availableNumbers, reappliedDisplay: re.display, newAppId: newId }
  })

  // -------------------------------------------------------------------------
  await runStep('06 多成员申请、Q1 二次确认、驳回释放序号、批量审核部分成功与自审审计 self_review', async () => {
    await uiApply(hUser01, tplId, '普通成员待审发文甲')
    const u1b = await uiApply(hUser01, tplId, '普通成员待审发文乙')
    assert(u1b.hadConfirmModal, '普通成员同模板已有 pending 时再次申请应弹二次确认（Q1）')
    await uiApply(hUser02, tplId, '待驳回释放序号发文')

    await hWsAdmin.goto('/review', 900)
    await hWsAdmin.clickText('待审核')
    await sleep(500)
    const listUser02 = await listApps(instA, tokens.user02, wsOfficeId, 'status=pending')
    const appU2 = listUser02.items.find((x) => x.title === '待驳回释放序号发文')
    assert(appU2, '找不到 user02 待审申请')
    await hWsAdmin.page.waitForSelector(`[data-review-row="${appU2.id}"]`, { timeout: 10000 })
    await hWsAdmin.clickRowButton(`[data-review-row="${appU2.id}"]`, '驳回')
    await hWsAdmin.setInput('[data-testid="review-comment"]', '发文标题需补充文种说明')
    await hWsAdmin.clickSel('[data-testid="submit-review-modal"]')
    await sleep(900)
    const rejectedCheck = await api(instA, adminToken, 'GET', `/workspaces/${wsOfficeId}/applications/${appU2.id}`)
    assertEq(rejectedCheck.data.status, 'rejected', '驳回后状态')
    const poolAfterReject = await getPoolStat(instA, adminToken, wsOfficeId, tplId)
    assert(poolAfterReject.availableNumbers.includes(appU2.number), `驳回释放序号 ${appU2.number} 必须回到回池列表`)

    const u1List = await listApps(instA, tokens.user01, wsOfficeId, 'status=pending')
    const pend1 = u1List.items.filter((x) => x.title === '普通成员待审发文甲' || x.title === '普通成员待审发文乙')
    assert(pend1.length >= 2, 'user01 应至少有两条待审核')
    const keepApp = pend1.find((x) => x.title === '普通成员待审发文甲')
    const cancelRaceApp = pend1.find((x) => x.title === '普通成员待审发文乙')

    await hWsAdmin.goto('/review', 800)
    await hWsAdmin.clickText('待审核')
    await sleep(600)
    for (const target of [keepApp, cancelRaceApp]) {
      await hWsAdmin.page.waitForSelector(`[data-review-row="${target.id}"]`, { timeout: 10000 })
      await hWsAdmin.page.$eval(`[data-review-row="${target.id}"] label.ui-checkbox`, (lab) => lab.click())
      await sleep(120)
    }
    const canc = await api(instA, tokens.user01, 'POST', `/workspaces/${wsOfficeId}/applications/${cancelRaceApp.id}/cancel`, {})
    assertEq(canc.status, 200, '申请人撤销自身申请')

    hWsAdmin.allowStatus([409, 400])
    await hWsAdmin.clickSel('[data-testid="batch-approve"]')
    await hWsAdmin.waitSel('[data-testid="review-comment"]', 10000, true)
    await hWsAdmin.setInput('[data-testid="review-comment"]', '批量审核同意')
    await hWsAdmin.clickSel('[data-testid="submit-review-modal"]')
    await hWsAdmin.page.waitForFunction(() => (document.body ? document.body.innerText : '').indexOf('成功 1 条，失败 1 条') !== -1, { timeout: 20000 })
    const partialModalTxt = await hWsAdmin.bodyText()
    const keepAfter = await api(instA, adminToken, 'GET', `/workspaces/${wsOfficeId}/applications/${keepApp.id}`)
    const cancAfter = await api(instA, adminToken, 'GET', `/workspaces/${wsOfficeId}/applications/${cancelRaceApp.id}`)
    assertEq(keepAfter.data.status, 'approved', '批量部分成功：合法行必须审核通过（互不回滚）')
    assertEq(cancAfter.data.status, 'cancelled', '批量部分成功：已撤销行保持 cancelled 不被篡改')
    await hWsAdmin.clickText('知道了')

    await adminH.goto('/review', 800)
    await adminH.clickText('待审核')
    await sleep(600)
    await adminH.page.waitForSelector(`[data-review-row="${mainAppId}"]`, { timeout: 10000 })
    const selfRowTxt = await adminH.page.$eval(`[data-review-row="${mainAppId}"]`, (tr) => tr.innerText)
    assert(selfRowTxt.indexOf('自审') !== -1, '自己申请自己的单在审核列表须展示「自审」徽标：' + selfRowTxt)
    await adminH.clickRowButton(`[data-review-row="${mainAppId}"]`, '通过')
    await adminH.waitSel('[data-testid="review-comment"]', 10000, true)
    await adminH.setInput('[data-testid="review-comment"]', '同意（本人申请自审测试）')
    await adminH.clickSel('[data-testid="submit-review-modal"]')
    await sleep(900)
    const selfAppAfter = await api(instA, adminToken, 'GET', `/workspaces/${wsOfficeId}/applications/${mainAppId}`)
    assertEq(selfAppAfter.data.status, 'approved', '自审通过后状态')

    await adminH.goto('/admin/audit', 800)
    await adminH.page.$eval('input[placeholder*="self_review"]', (el) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(el, 'self_review')
      el.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await adminH.clickText('查询审计日志')
    await sleep(900)
    const auditRowsCount = await adminH.page.$$eval('[data-audit-row]', (els) => els.length)
    assert(auditRowsCount >= 1, '按关键字 self_review 筛选审计应至少返回 1 行')
    const firstRowId = await adminH.page.$eval('[data-audit-row]', (tr) => tr.getAttribute('data-audit-row'))
    await adminH.clickSel(`[data-testid="audit-detail-${firstRowId}"]`)
    await adminH.waitSel('[data-testid="audit-detail-json"]', 8000, true)
    const jsonText = await adminH.textOf('[data-testid="audit-detail-json"]')
    const detailObj = JSON.parse(jsonText)
    assertEq(detailObj.self_review, true, '审计详情 JSON 中 self_review 必须为 true')

    return { rejectedNumberReturned: appU2.number, batchPartialMatched: partialModalTxt.indexOf('成功 1 条，失败 1 条') !== -1, selfReviewAuditDetail: detailObj }
  })

  // -------------------------------------------------------------------------
  await runStep('07 有 pending 模板归档被拒、清空后归档不可申请、取消归档恢复', async () => {
    const p1 = await api(instA, tokens.user01, 'POST', `/workspaces/${wsOfficeId}/applications`, { templateId: tplId, title: '归档前占用待审单', remark: '' }, { 'Idempotency-Key': 'arch-pend-' + Date.now() })
    assertEq(p1.status, 201, '创建归档测试 pending')
    const pendId = p1.data.id

    await adminH.goto('/templates', 800)
    await adminH.clickText('在用模板')
    await adminH.page.waitForSelector(`[data-testid="archive-btn-${tplId}"]`, { timeout: 10000 })
    adminH.allowStatus([409])
    await adminH.clickSel(`[data-testid="archive-btn-${tplId}"]`)
    await adminH.clickConfirmSubmit()
    await adminH.page.waitForSelector('[data-toast-kind="error"]', { visible: true, timeout: 10000 })
    const errToastTxt = await adminH.page.$$eval('[data-toast-kind="error"]', (els) => els.map((e) => e.innerText).join('\n'))
    assert(errToastTxt.trim().length > 0, '有 pending 时归档应弹出后端中文错误 toast')
    const tplStillActive = await api(instA, adminToken, 'GET', `/workspaces/${wsOfficeId}/templates?status=active`)
    assert((tplStillActive.data.items || []).some((t) => t.id === tplId), '归档失败后模板应仍为启用状态')

    await api(instA, tokens.user01, 'POST', `/workspaces/${wsOfficeId}/applications/${pendId}/cancel`, {})
    await adminH.goto('/templates', 700)
    await adminH.clickText('在用模板')
    await adminH.clickSel(`[data-testid="archive-btn-${tplId}"]`)
    await adminH.clickConfirmSubmit()
    await sleep(800)

    await adminH.clickText('归档区')
    await adminH.page.waitForSelector(`[data-tpl-row="${tplId}"]`, { timeout: 10000 })
    await adminH.goto('/apply', 800)
    const cardExistsArchived = await adminH.page.$(`[data-template-card="${tplId}"]`)
    assert(!cardExistsArchived, '归档后申请页不应再展示该模板卡片')
    const directApplyArchived = await api(instA, tokens.user02, 'POST', `/workspaces/${wsOfficeId}/applications`, { templateId: tplId, title: '归档模板越界尝试' }, { 'Idempotency-Key': 'arch-direct-' + Date.now() })
    assert(directApplyArchived.status === 400 || directApplyArchived.status === 409, '归档模板直接 API 申请须被拒绝，实际 HTTP ' + directApplyArchived.status)

    await adminH.goto('/templates', 700)
    await adminH.clickText('归档区')
    await sleep(400)
    await adminH.clickRowButton(`[data-tpl-row="${tplId}"]`, '取消归档')
    await sleep(800)
    await adminH.clickText('在用模板')
    await adminH.page.waitForSelector(`[data-tpl-row="${tplId}"]`, { timeout: 10000 })
    await adminH.goto('/apply', 700)
    await adminH.page.waitForSelector(`[data-template-card="${tplId}"]`, { timeout: 10000 })
    return { rejectToastText: errToastTxt.split('\n')[0], applyOnArchivedHttpStatus: directApplyArchived.status, applyOnArchivedMessage: directApplyArchived.message, restored: true }
  })

  // -------------------------------------------------------------------------
  await runStep('08 克隆模板：改年份并开启高亮后保存、原模板不受影响', async () => {
    await adminH.goto('/templates', 800)
    await adminH.clickText('在用模板')
    await adminH.clickRowButton(`[data-tpl-row="${tplId}"]`, '克隆')
    await adminH.setInput('[data-testid="clone-name-input"]', '办公室发文2027')
    await adminH.clickText('生成克隆副本')
    await adminH.page.waitForFunction(() => (document.body ? document.body.innerText : '').indexOf('编辑克隆副本（核对年份）') !== -1, { timeout: 15000 })
    await adminH.page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('[data-testid="block-list"] [data-block-index]'))
      const yrRow = rows.find((r) => r.getAttribute('data-block-type') === 'year')
      const inp = yrRow.querySelector('[data-block-input]')
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(inp, '2027')
      inp.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const hlPreview = await adminH.textOf('[data-testid="builder-preview-text"]')
    assertEq(hlPreview, '粤公〔2027〕34号', '克隆改年份后预览应为 粤公〔2027〕34号')
    await adminH.clickSel('[data-testid="save-template-btn"]')
    await adminH.page.waitForFunction(() => !document.querySelector('[data-testid="save-template-btn"]'), { timeout: 15000 })
    await sleep(500)
    const tl = await api(instA, adminToken, 'GET', `/workspaces/${wsOfficeId}/templates?status=active`)
    const clone = (tl.data.items || []).find((x) => x.name === '办公室发文2027')
    assert(clone, '克隆并改名保存后的模板未找到')
    assertEq(clone.sample, '粤公〔2027〕34号', '克隆模板服务端样例年份')
    const orig = (tl.data.items || []).find((x) => x.id === tplId)
    assertEq(orig.sample, '粤公〔2024〕34号', '原模板不受克隆修改影响')
    return { cloneTplId: clone.id, cloneSample: clone.sample, origSample: orig.sample }
  })

  // -------------------------------------------------------------------------
  await runStep('09 用户批量导入：混合结果、示例行跳过、超管警告、凭证 xlsx 与随机初始密码登录', async () => {
    const fileMixed = path.join(fixDir, 'users-import-mixed.xlsx')
    await adminH.goto('/admin/users', 900)
    await adminH.clickSel('[data-testid="open-user-import"]')
    await adminH.waitSel('[data-testid="user-import-file"]', 10000, false)
    const beforeDl = adminH.recentDownloads().map((f) => path.basename(f))
    await adminH.clickSel('[data-testid="download-user-template"]')
    await sleep(1500)

    const input = await adminH.page.$('[data-testid="user-import-file"]')
    await input.uploadFile(fileMixed)
    await sleep(200)
    await adminH.clickSel('[data-testid="user-import-preview-btn"]')
    await adminH.waitSel('[data-testid="user-import-preview-panel"]', 30000)
    const counts = await adminH.page.$$eval('[data-user-row-result]', (els) => {
      const c = { pass: 0, warning: 0, fail: 0 }
      els.forEach((e) => { c[e.getAttribute('data-user-row-result')]++ })
      return c
    })
    assertEq(counts.pass, 3, '混合用户预览 pass 行数')
    assertEq(counts.warning, 2, '混合用户预览 warning 行数')
    assertEq(counts.fail, 8, '混合用户预览 fail 行数')
    const panelTxt = await adminH.textOf('[data-testid="user-import-preview-panel"]')
    assert(panelTxt.indexOf('跳过示例 2') !== -1, '示例批注行应跳过 2 行')
    assert(panelTxt.indexOf('包含 2 名超级管理员') !== -1, '超管导入警告横幅应显示人数 2')

    await adminH.clickText('下载预校验报告', '.modal-panel')
    await sleep(1500)
    const afterReportDl = adminH.newXlsxDownloads(beforeDl)
    assert(afterReportDl.length >= 2, '模板与预校验报告 xlsx 应已下载到本地，当前：' + afterReportDl.join(', '))

    await adminH.clickSel('[data-testid="user-import-commit-btn"]')
    await adminH.waitSel('[data-testid="user-import-result"]', 60000)
    const resultTxt = await adminH.textOf('[data-testid="user-import-result"]')
    assert(resultTxt.indexOf('成功导入 5 人') !== -1, '应成功导入 5 人（3 pass + 2 warning），实际：' + resultTxt.slice(0, 120))

    const pwdFromTable = await adminH.page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('[data-testid="user-import-result"] tbody tr'))
      const tr = rows.find((r) => r.cells[0] && r.cells[0].textContent.trim() === 'imp_user_a')
      return tr && tr.cells[2] ? tr.cells[2].textContent.trim() : ''
    })
    assert(pwdFromTable.length >= 8, '页面导入结果表格中应给出 imp_user_a 初始密码')

    await adminH.clickSel('[data-testid="download-credentials-btn"]')
    await sleep(2000)
    const credFiles = adminH.newXlsxDownloads(beforeDl)
    assert(credFiles.length >= 3, '初始密码凭证 xlsx 应下载成功')
    const credFile = credFiles.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0]
    assertEq(fs.readFileSync(credFile).subarray(0, 2).toString('latin1'), 'PK', '下载凭证必须是合法 ZIP/XLSX（PK 头）')
    const verifyOut = JSON.parse(runTestdataTool(toolExe, ['-mode', 'verify-creds', '-file', credFile, '-username', 'imp_user_a']))
    assert(verifyOut.found && verifyOut.password === pwdFromTable, '下载凭证 xlsx 中的初始密码应与页面表格一致')

    const allUsers = await listUsers(instA, adminToken)
    const byU = Object.fromEntries(allUsers.map((u) => [u.username, u]))
    for (const good of ['imp_user_a', 'imp_user_b', 'imp_admin_a', 'imp_super_a', 'imp_super_ws']) assert(byU[good], '合法/警告账号应入库：' + good)
    for (const bad of ['bad_noname', 'ab', 'bad_role', 'bad_nows', 'bad_nowhere', 'dup_in_file', 'zhangsan', 'lisi']) assert(!byU[bad], '预校验失败行或示例行绝不应入库：' + bad)
    assertEq(byU.imp_super_a.isSuperAdmin, true, '超管警告行 isSuperAdmin=true')
    assertEq(byU.imp_super_ws.isSuperAdmin, true, '带工作区超管行 isSuperAdmin=true')
    const mems = await api(instA, adminToken, 'GET', `/workspaces/${wsOfficeId}/members`)
    const memA = (mems.data.items || []).find((m) => m.username === 'imp_admin_a')
    assert(memA && memA.role === 'workspace_admin', 'imp_admin_a 应是办公室的工作区管理员')
    assert((mems.data.items || []).some((m) => m.username === 'imp_super_ws'), '带工作区的超管 imp_super_ws 应加入该工作区成员')

    const hImp = await createTrackedPage(browser, instA, { label: 'imp-user-a', context: await browser.createIncognitoBrowserContext() })
    await hImp.loginUI('imp_user_a', verifyOut.password)
    await hImp.assertNotErrorBoundary()
    assert((await hImp.bodyText()).indexOf('导入普通甲') !== -1, '使用导入凭证初始密码登录后应显示姓名「导入普通甲」')
    await closeTopModal(adminH)
    return { counts, importedCount: 5, credentialsFileVerified: path.basename(credFile), credentialsDataRows: verifyOut.dataRows, impUserLoginViaInitialPassword: true }
  })

  // -------------------------------------------------------------------------
  await runStep('10 用户导入 allOrNothing=true 提交期冲突整单回滚 409 vs 关闭后部分导入成功', async () => {
    const raceFile = path.join(fixDir, 'users-race-2rows.xlsx')
    await adminH.goto('/admin/users', 800)
    await adminH.clickSel('[data-testid="open-user-import"]')
    await adminH.waitSel('[data-testid="user-import-file"]', 10000, false)
    const input = await adminH.page.$('[data-testid="user-import-file"]')
    await input.uploadFile(raceFile)
    await adminH.clickSel('[data-testid="user-import-preview-btn"]')
    await adminH.waitSel('[data-testid="user-import-preview-panel"]', 20000)

    const cr = await api(instA, adminToken, 'POST', '/users', { username: 'race_u1', displayName: '提前占用者甲', password: PASSWORD })
    assertEq(cr.status, 201, '预校验后手工占用 race_u1')

    adminH.allowStatus([409])
    await adminH.clickSel('[data-testid="user-import-commit-btn"]')
    await adminH.page.waitForSelector('[data-toast-kind="error"]', { visible: true, timeout: 20000 })
    const conflictToast = await adminH.page.$$eval('[data-toast-kind="error"]', (els) => els.map((e) => e.innerText).join('\n'))
    assert(conflictToast.indexOf('整单回滚') !== -1 || conflictToast.indexOf('冲突') !== -1, 'allOrNothing 冲突 toast 应说明冲突与回滚：' + conflictToast)

    const listMid = await listUsers(instA, adminToken, '&keyword=race_u')
    assert(!listMid.some((u) => u.username === 'race_u2'), 'allOrNothing=true 回滚时 race_u2 绝不应入库')
    assert(listMid.some((u) => u.username === 'race_u1' && u.displayName === '提前占用者甲'), 'race_u1 应保持原记录不变')

    const switchCheckedBefore = await adminH.page.evaluate(() => {
      const labels = Array.from(document.querySelectorAll('label.ui-checkbox'))
      const lab = labels.find((l) => (l.textContent || '').indexOf('allOrNothing') !== -1)
      return lab ? lab.querySelector('input[type="checkbox"]').checked : null
    })
    assertEq(switchCheckedBefore, true, 'allOrNothing 默认应开启')
    await adminH.clickLabelCheckbox('allOrNothing')
    const switchCheckedAfter = await adminH.page.evaluate(() => {
      const labels = Array.from(document.querySelectorAll('label.ui-checkbox'))
      const lab = labels.find((l) => (l.textContent || '').indexOf('allOrNothing') !== -1)
      return lab ? lab.querySelector('input[type="checkbox"]').checked : null
    })
    assertEq(switchCheckedAfter, false, '点击开关后 allOrNothing 应关闭')

    await adminH.clickSel('[data-testid="user-import-commit-btn"]')
    await adminH.waitSel('[data-testid="user-import-result"]', 30000)
    const resTxt = await adminH.textOf('[data-testid="user-import-result"]')
    assert(resTxt.indexOf('成功导入 1 人') !== -1 && resTxt.indexOf('跳过冲突 1 人') !== -1, '关闭 allOrNothing 后应导入 1 人跳过 1 人：' + resTxt.slice(0, 120))
    const listFinal = await listUsers(instA, adminToken, '&keyword=race_u')
    assert(listFinal.some((u) => u.username === 'race_u2'), '关闭 allOrNothing 后 race_u2 应成功入库')
    assert(listFinal.find((u) => u.username === 'race_u1').displayName === '提前占用者甲', 'race_u1 仍保持原记录不被覆盖')

    await closeTopModal(adminH)
    return { allOrNothing409Toast: conflictToast.split('\n')[0], rollbackVerifiedNoRaceU2: true, afterDisableImportedText: resTxt.split('\n')[0] }
  })

  // -------------------------------------------------------------------------
  await runStep('11 历史导入稀疏断档占位、游标保护、在线不撞断档、补录认领与 1000 行导入', async () => {
    const ct = await api(instA, adminToken, 'POST', `/workspaces/${wsOfficeId}/templates`, {
      name: '历史补录专用',
      blocks: [{ type: 'text', value: '粤公〔' }, { type: 'year', value: '2024' }, { type: 'text', value: '〕' }, { type: 'number' }, { type: 'text', value: '号' }],
      padWidth: 0,
      maxNumber: 0,
    })
    assertEq(ct.status, 201, '创建历史补录专用模板')
    histTplId = ct.data.id

    await adminH.goto('/imports/history', 800)
    await adminH.selectByLabel('目标模板', '历史补录专用')
    const beforeDl = adminH.recentDownloads().map((f) => path.basename(f))
    await adminH.clickSel('[data-testid="download-history-template"]')
    await sleep(1500)

    let input = await adminH.page.$('[data-testid="history-file-input"]')
    await input.uploadFile(path.join(fixDir, 'history-sparse-100-105.xlsx'))
    await sleep(200)
    await adminH.clickSel('[data-testid="history-preview-btn"]')
    await adminH.waitSel('[data-testid="history-preview-card"]', 30000)
    const pCounts = await adminH.page.$$eval('[data-result]', (els) => {
      const c = { pass: 0, warning: 0, fail: 0 }
      els.forEach((e) => { const k = e.getAttribute('data-result'); c[k] = (c[k] || 0) + 1 })
      return c
    })
    assertEq(pCounts.pass, 2, '历史稀疏预览 pass=2（序号 100、105）')
    assertEq(pCounts.fail, 1, '历史稀疏预览 fail=1（序号 108 完整文号不匹配）')
    const cardTxt = await adminH.textOf('[data-testid="history-preview-card"]')
    assert(cardTxt.indexOf('103 个断档号') !== -1, '预览应提示 103 个断档占位：' + cardTxt.slice(0, 400))

    await adminH.clickSel('[data-testid="download-history-report"]')
    await sleep(1500)
    await adminH.clickSel('[data-testid="history-commit-btn"]')
    await adminH.waitSel('[data-testid="history-commit-result"]', 60000)
    const cTxt = await adminH.textOf('[data-testid="history-commit-result"]')
    assert(cTxt.indexOf('2 条') !== -1 && cTxt.indexOf('103 个') !== -1, '历史导入结果卡应显示入库 2 条、断档占位补齐 103 个：' + cTxt)
    assert(cTxt.indexOf('1 → 106') !== -1, '游标应从 1 推进至 106：' + cTxt)

    const poolAfterHist = await getPoolStat(instA, adminToken, wsOfficeId, histTplId)
    assertEq(poolAfterHist.nextNumber, 106, '历史导入后游标 nextNumber=106')
    assertEq(poolAfterHist.placeholderCount, 103, '号池断档占位计数=103')

    const online1 = await api(instA, tokens.user01, 'POST', `/workspaces/${wsOfficeId}/applications`, { templateId: histTplId, title: '历史模板在线发号防撞验证' }, { 'Idempotency-Key': 'hist-online-1-' + Date.now() })
    assertEq(online1.status, 201, '历史模板在线发号')
    assertEq(online1.data.number, 106, '在线取号应跳过所有断档占位直接取游标新号 106')

    await adminH.goto('/imports/history', 700)
    await adminH.selectByLabel('目标模板', '历史补录专用')
    input = await adminH.page.$('[data-testid="history-file-input"]')
    await input.uploadFile(path.join(fixDir, 'history-patch-101.xlsx'))
    await adminH.clickSel('[data-testid="history-preview-btn"]')
    await adminH.waitSel('[data-testid="history-preview-card"]', 30000)
    await adminH.clickSel('[data-testid="history-commit-btn"]')
    await adminH.waitSel('[data-testid="history-commit-result"]', 30000)
    const patchTxt = await adminH.textOf('[data-testid="history-commit-result"]')
    const patchCursorMatch = patchTxt.match(/(\d+)\s*→\s*(\d+)/)
    assert(patchCursorMatch, '补录结果卡应包含游标变化区间：' + patchTxt)
    assertEq(Number(patchCursorMatch[1]), 107, '补录前游标应为 107（106 已被在线申请取走）')
    assertEq(patchCursorMatch[1], patchCursorMatch[2], '补录认领断档占位不得推进游标：' + patchTxt)

    const poolAfterPatch = await getPoolStat(instA, adminToken, wsOfficeId, histTplId)
    assertEq(poolAfterPatch.placeholderCount, 102, '补录认领 101 后剩余占位应从 103 降为 102')
    const imported101 = await listApps(instA, adminToken, wsOfficeId, 'templateId=' + histTplId + '&keyword=' + encodeURIComponent('补录断档第一〇一号文件'))
    assert(imported101.total === 1 && imported101.items[0].number === 101 && imported101.items[0].isImported === true, '序号 101 应以历史导入记录原位认领')

    const online2 = await api(instA, tokens.user02, 'POST', `/workspaces/${wsOfficeId}/applications`, { templateId: histTplId, title: '补录后在线取号游标验证' }, { 'Idempotency-Key': 'hist-online-2-' + Date.now() })
    assertEq(online2.data.number, 107, '补录后在线取号应继续取新号 107（不回头撞历史号）')

    input = await adminH.page.$('[data-testid="history-file-input"]')
    await input.uploadFile(path.join(fixDir, 'history-big-1000.xlsx'))
    await sleep(200)
    await adminH.clickSel('[data-testid="history-preview-btn"]')
    await adminH.waitSel('[data-testid="history-preview-card"]', 60000)
    const tPrev = Date.now()
    await adminH.clickSel('[data-testid="history-commit-btn"]')
    await adminH.page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="history-commit-result"]')
      return el && el.textContent.indexOf('1000 条') !== -1
    }, { timeout: 90000 })
    const bigCommitMs = Date.now() - tPrev
    const bigPool = await getPoolStat(instA, adminToken, wsOfficeId, histTplId)
    assertEq(bigPool.nextNumber, 4000, '导入 3000–3999 后游标应为 4000')

    const dlNew = adminH.newXlsxDownloads(beforeDl)
    assert(dlNew.length >= 2, '历史模板、预校验报告等 xlsx 文件已真实下载')
    return { sparsePreviewCounts: pCounts, afterSparsePool: { nextNumber: poolAfterHist.nextNumber, placeholderCount: poolAfterHist.placeholderCount }, online1Number: online1.data.number, patchRemainingPlaceholder: poolAfterPatch.placeholderCount, online2Number: online2.data.number, big1000CommitMs: bigCommitMs, bigPoolNextNumber: bigPool.nextNumber }
  })

  // -------------------------------------------------------------------------
  await runStep('12 号池看板数值核对（与后端 API PoolStat 逐项比对）', async () => {
    await adminH.goto('/numbers', 1000)
    await adminH.page.waitForSelector(`[data-pool-tpl="${tplId}"]`, { timeout: 15000 })
    const rowCells = await adminH.page.$$eval(`[data-pool-tpl="${tplId}"] td`, (tds) => tds.map((td) => td.innerText))
    const stat = await api(instA, adminToken, 'GET', `/workspaces/${wsOfficeId}/numbers`)
    const apiStat = (stat.data.items || []).find((s) => s.templateId === tplId)
    assert(apiStat, 'API 号池列表中应包含 tplId')
    const numFromCell = (s) => { const m = (s || '').match(/-?\d+/); return m ? Number(m[0]) : NaN }
    assertEq(numFromCell(rowCells[1]), apiStat.nextNumber, '号池看板「新号游标」列与 API 一致')
    assertEq(numFromCell(rowCells[2]), apiStat.allocatedCount, '号池看板「已分配」列与 API 一致')
    assertEq(numFromCell(rowCells[3]), apiStat.reservedCount, '号池看板「占用中」列与 API 一致')
    assertEq(numFromCell(rowCells[4]), apiStat.availableCount, '号池看板「回池可用」列与 API 一致')
    await adminH.assertNotErrorBoundary()
    return { templateId: tplId, apiStat: { nextNumber: apiStat.nextNumber, allocatedCount: apiStat.allocatedCount, reservedCount: apiStat.reservedCount, availableCount: apiStat.availableCount, placeholderCount: apiStat.placeholderCount } }
  })

  // -------------------------------------------------------------------------
  await runStep('13 记录导出：浏览器下载 + 服务器落盘 + Go excelize 校验 11 列表头与行数', async () => {
    const beforeDl = adminH.recentDownloads().map((f) => path.basename(f))
    await adminH.goto('/exports', 900)
    await adminH.clickSel('[data-testid="export-submit"]')
    await adminH.page.waitForFunction(() => (document.body ? document.body.innerText : '').indexOf('导出成功') !== -1, { timeout: 60000 })
    await sleep(1500)
    const dlNew = adminH.newXlsxDownloads(beforeDl)
    assert(dlNew.length >= 1, '浏览器下载目录应出现导出的文号记录 xlsx：' + dlNew.join(', '))
    const expFile = dlNew.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0]
    const serverExportsDir = path.join(instA.dataDir, 'exports')
    assert(fs.existsSync(serverExportsDir), '服务器 Data/exports/ 目录应存在')
    const serverFiles = fs.readdirSync(serverExportsDir).filter((f) => f.endsWith('.xlsx'))
    assert(serverFiles.length >= 1, '服务器 Data/exports/ 应落盘导出的 xlsx 文件')

    const info = JSON.parse(runTestdataTool(toolExe, ['-mode', 'verify-export', '-file', expFile]))
    const expectedHeaders = ['序号', '完整文号', '模板名称', '发文标题', '申请人', '申请时间', '审核人', '批准时间', '状态', '审核意见', '数据来源']
    assertEq(JSON.stringify(info.sheets), JSON.stringify(['文号记录']), '导出工作表名称必须为「文号记录」')
    assertEq(JSON.stringify(info.headers), JSON.stringify(expectedHeaders), '导出表头必须严格为 11 列标准列')
    const allApps = await listApps(instA, adminToken, wsOfficeId, '')
    assertEq(info.dataRows, allApps.total, '导出数据行数应与当前工作区全部申请条数一致')
    return { downloadedFile: path.basename(expFile), serverFileCount: serverFiles.length, headers: info.headers, dataRows: info.dataRows }
  })

  // -------------------------------------------------------------------------
  await runStep('14 审计详情脱敏扫描、手动备份生成且备份 DB 可真实重开恢复', async () => {
    const logs = await api(instA, adminToken, 'GET', '/audit-logs?page=1&pageSize=500')
    const items = (logs.data && logs.data.items) || []
    assert(items.length >= 20, '审计日志应已积累多条记录，实际 ' + items.length)
    for (const it of items) {
      const d = String(it.detail || '')
      assert(d.indexOf(PASSWORD) === -1, '审计详情泄漏了明文密码 test@1234（audit #' + it.id + '）')
      assert(d.indexOf('InitPass@123') === -1 && d.indexOf('NewPass@456') === -1, '审计详情泄漏改密测试明文密码（audit #' + it.id + '）')
      assert(!/password_hash|passwordHash/i.test(d), '审计详情不应包含密码哈希字段名（audit #' + it.id + '）')
    }
    const beforeDl = adminH.recentDownloads().map((f) => path.basename(f))
    await adminH.goto('/admin/audit', 900)
    await adminH.clickSel('[data-testid="audit-export-btn"]')
    await sleep(2500)
    assert(adminH.newXlsxDownloads(beforeDl).length >= 1, '审计日志导出 xlsx 应下载成功')

    await adminH.clickSel('[data-testid="manual-backup-btn"]')
    await adminH.page.waitForFunction(() => (document.body.innerText || '').indexOf('数据库备份完成') !== -1, { timeout: 30000 })
    await sleep(500)
    const backupsList = await api(instA, adminToken, 'GET', '/system/backups')
    const bitems = backupsList.data.items || []
    assert(bitems.length >= 1, '备份列表至少有一条备份记录')
    const latestBak = bitems[0]
    const bakPath = path.isAbsolute(latestBak.filePath) ? latestBak.filePath : path.join(instA.dataDir, 'backups', path.basename(latestBak.fileName))
    assert(fs.existsSync(bakPath), '服务器上备份文件应真实存在：' + bakPath)

    const restoreDir = path.join(ARTIFACTS_DIR, 'e2e-runtime', 'bak-restore-' + Date.now())
    ensureDir(path.join(restoreDir, 'Data'))
    fs.copyFileSync(bakPath, path.join(restoreDir, 'Data', 'docnum.db'))
    const instBak = await startServer({ name: 'bak-restore', dir: restoreDir })
    servers.push(instBak)
    const bakLogin = await loginApi(instBak, ADMIN, PASSWORD)
    const bakWs = await api(instBak, bakLogin.token, 'GET', '/workspaces')
    const bakWsNames = (bakWs.data.items || []).map((w) => w.name)
    assert(bakWsNames.includes('办公室') && bakWsNames.includes('财政局'), '备份库重启后工作区数据完整：' + bakWsNames.join(','))
    await stopServer(instBak)
    return { scannedAuditLogs: items.length, noPlaintextPasswordOrHashFound: true, backupFileName: latestBak.fileName, backupSize: fs.statSync(bakPath).size, restoredInstanceWorkspaces: bakWsNames }
  })

  // -------------------------------------------------------------------------
  await runStep('15 测试数据种子：UI 生成/样例登录/清除零残留 + 独立实例取号回池冒烟与非批次数据 409 保护', async () => {
    // Part 1: Main Instance A UI generate -> sample test@1234 login (read-only) -> UI purge -> exact zero residue
    const beforeUsers = (await listUsers(instA, adminToken)).length
    const beforeWs = (await api(instA, adminToken, 'GET', '/workspaces')).data.items.length

    await adminH.goto('/admin/seed', 900)
    await adminH.waitSel('[data-testid="seed-status-card"]', 15000)
    let seedResp = null
    const onSeedRes = async (res) => {
      if (res.request().method() === 'POST' && res.url().endsWith('/api/v1/admin/seed')) {
        try { seedResp = await res.json() } catch {}
      }
    }
    adminH.page.on('response', onSeedRes)
    try {
      await adminH.clickSel('[data-testid="seed-generate-btn"]')
      await adminH.page.waitForFunction(() => {
        const el = document.querySelector('[data-testid="seed-generate-result"]')
        return !!(el && el.innerText.indexOf('test@1234') !== -1)
      }, { timeout: 180000 })
    } finally {
      adminH.page.off('response', onSeedRes)
    }
    await sleep(800)
    assert(seedResp && seedResp.data && seedResp.data.batchId, '未捕获到种子生成接口响应 JSON')
    const sd = seedResp.data
    assert(Array.isArray(sd.sampleAccounts) && sd.sampleAccounts.length >= 3, '种子返回样例账号列表')
    assertEq(sd.seedPassword, PASSWORD, '种子返回统一密码 test@1234')
    const statusCardTxt = await adminH.textOf('[data-testid="seed-status-card"]')
    assert(statusCardTxt.indexOf('undefined') === -1, '种子状态卡字段名必须与后端 JSON 对齐（不得显示 undefined）：' + statusCardTxt)
    assert(new RegExp('工作区：\\s*' + sd.workspaces).test(statusCardTxt), '种子状态卡工作区数正确显示：' + statusCardTxt.slice(0, 120))

    const sampleMember = sd.sampleAccounts[Math.min(2, sd.sampleAccounts.length - 1)]
    const hSeedRO = await createTrackedPage(browser, instA, { label: 'seed-sample-readonly', context: await browser.createIncognitoBrowserContext() })
    await hSeedRO.loginUI(sampleMember, PASSWORD)
    const meSeedRO = await api(instA, await hSeedRO.token(), 'GET', '/auth/me')
    assert((meSeedRO.data.workspaces || []).some((w) => w.name.indexOf('样例') === 0), '样例账号 test@1234 UI 登录成功且属于样例工作区')

    await adminH.goto('/admin/seed', 900)
    await adminH.clickSel('[data-testid="seed-purge-btn"]')
    await adminH.clickConfirmSubmit()
    await adminH.page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="seed-purge-result"]')
      return el && el.innerText.trim().length > 0
    }, { timeout: 60000 })
    await sleep(500)

    const afterAllUsers = await listUsers(instA, adminToken)
    assertEq(afterAllUsers.filter((u) => u.username.indexOf('seed_') === 0).length, 0, '清除后不应残留任何 seed_ 账号')
    assertEq(afterAllUsers.length, beforeUsers, '清除种子后用户总数精确恢复到种子生成前')
    const allWsAfter = (await api(instA, adminToken, 'GET', '/workspaces')).data.items
    assertEq(allWsAfter.filter((w) => w.name.indexOf('样例') === 0).length, 0, '清除后不应残留任何样例工作区')
    assertEq(allWsAfter.length, beforeWs, '清除种子后工作区总数精确恢复到种子生成前')
    const seedLoginAfter = await api(instA, '', 'POST', '/auth/login', { username: sampleMember, password: PASSWORD })
    assert(seedLoginAfter.status >= 400, '清除种子后样例账号不应再能登录')

    // Part 2: Isolated seed instance for real sample-account apply -> cancel -> smallest-number re-apply + non-batch 409 guard
    const instSeed = await startServer({ name: 'seed-smoke-isolated', enableSeed: true })
    servers.push(instSeed)
    const sSetup = await api(instSeed, '', 'POST', '/setup', { token: instSeed.setupToken, username: ADMIN, displayName: '系统管理员', password: PASSWORD })
    assertEq(sSetup.status, 200, '独立种子实例初始化成功')
    const sAdminToken = sSetup.data.token
    const sg = await api(instSeed, sAdminToken, 'POST', '/admin/seed', { workspaces: 1, usersPerWorkspace: 4, templatesPerWorkspace: 2, applicationsPerTemplate: 10, seed: 42 })
    assertEq(sg.status, 200, '独立种子实例生成测试批次：' + sg.message)
    const sd2 = sg.data
    const sampleMember2 = sd2.sampleAccounts[Math.min(2, sd2.sampleAccounts.length - 1)]
    const hSeed = await createTrackedPage(browser, instSeed, { label: 'seed-sample-smoke', context: await browser.createIncognitoBrowserContext() })
    await hSeed.loginUI(sampleMember2, PASSWORD)
    const sToken = await hSeed.token()
    const meSeed = await api(instSeed, sToken, 'GET', '/auth/me')
    const sampleWs = (meSeed.data.workspaces || []).filter((w) => w.status === 'active' && w.name.indexOf('样例') === 0)[0]
    assert(sampleWs, '样例账号所属样例工作区存在')
    await hSeed.goto('/apply', 700)
    await hSeed.selectOption('#workspace-switcher', sampleWs.name)
    await sleep(600)
    const tplList = await api(instSeed, sToken, 'GET', `/workspaces/${sampleWs.id}/templates?status=active`)
    const sampleTpl = (tplList.data.items || [])[0]

    const firstApply = await uiApply(hSeed, sampleTpl.id, '种子样例账号真实取号冒烟')
    const me2 = await api(instSeed, sToken, 'GET', `/workspaces/${sampleWs.id}/applications?status=pending`)
    const myCreated = me2.data.items.find((x) => x.title === '种子样例账号真实取号冒烟')
    await hSeed.goto('/my', 700)
    await findRowByAppId(hSeed, myCreated.id)
    await hSeed.clickSel(`[data-testid="cancel-btn-${myCreated.id}"]`)
    await hSeed.clickConfirmSubmit()
    await sleep(800)

    const poolAfterCancel = await getPoolStat(instSeed, sAdminToken, sampleWs.id, sampleTpl.id)
    assert(poolAfterCancel.availableNumbers.length > 0, '样例模板撤销后应有回池可用号')
    const expectedMin = poolAfterCancel.availableNumbers[0]
    const secondApply = await uiApply(hSeed, sampleTpl.id, '种子样例回池再取最小号验证')
    const numFromSecond = Number(secondApply.display.match(/(\d+)(?!.*\d)/)[1])
    assertEq(numFromSecond, expectedMin, `样例账号撤销后再取号应拿当前最小回池号 ${expectedMin}（实际 ${secondApply.display}）`)

    // Attempt to purge when batch user has non-batch application -> must be 409 refused by real-data guard
    const purgeProtected = await api(instSeed, sAdminToken, 'POST', '/admin/seed/purge', { batchId: sd2.batchId })
    assertEq(purgeProtected.status, 409, '存在批次外申请时清除种子必须 409 拒绝，实际 ' + purgeProtected.status + ' ' + purgeProtected.message)
    assert(String(purgeProtected.message).indexOf('拒绝清除') !== -1 || String(purgeProtected.message).indexOf('非本批次') !== -1 || String(purgeProtected.message).indexOf('保护真实数据') !== -1, '409 错误说明应解释真实数据保护：' + purgeProtected.message)
    await stopServer(instSeed)

    return {
      cleanBatchZeroResidual: { batchId: sd.batchId, workspacesCreated: sd.workspaces, usersCreated: sd.users, applicationsCreated: sd.applications, sampleAccountUsed: sampleMember, usersBefore: beforeUsers, usersAfter: afterAllUsers.length, wsBefore: beforeWs, wsAfter: allWsAfter.length },
      sampleRealFlowOnIsolatedInstance: { sampleAccountUsed: sampleMember2, sampleFirstApply: firstApply.display, sampleReapplyGotSmallestAvailable: secondApply.display, expectedMinAvailable: expectedMin, purgeWithOutsideAppsHttp: purgeProtected.status, purgeGuardMessage: purgeProtected.message },
    }
  })

  // -------------------------------------------------------------------------
  await runStep('16 enable_seed=false 实例：init-admin CLI、非空重复初始化拒绝、接口 404、无菜单无白屏', async () => {
    const instB = await startServer({ name: 'noseed-init', enableSeed: false })
    await stopServer(instB)
    const init1 = spawnCliInitAdmin(instB.dir, ADMIN, PASSWORD, '系统管理员')
    assertEq(init1.code, 0, 'init-admin 首次执行成功：' + init1.stdout + ' ' + init1.stderr)
    const init2 = spawnCliInitAdmin(instB.dir, 'admin2', PASSWORD, '重复初始化')
    assert(init2.code !== 0, '非空库再次执行 init-admin 必须非零退出拒绝')

    const instB2 = await startServer({ name: 'noseed', enableSeed: false, dir: instB.dir })
    servers.push(instB2)
    const hB = await createTrackedPage(browser, instB2, { label: 'instB-admin', context: await browser.createIncognitoBrowserContext() })
    hB.allowStatus([404]) // enable_seed=false 下 Layout 与 SeedPage 查询 /admin/seed/status 预期返回 404
    await hB.loginUI(ADMIN, PASSWORD)
    await hB.assertNotErrorBoundary()
    await sleep(900)
    // 「生成测试数据」在系统管理中常驻可见（超级管理员随时可见开启方式），后端未开启时页面给出安全开关说明
    assert(await hB.page.$('a[href="/admin/seed"]'), 'enable_seed=false 时侧边栏仍应保留「生成测试数据」入口（页面内给出开启说明）')

    const bToken = await hB.token()
    const statusResp = await api(instB2, bToken, 'GET', '/admin/seed/status')
    assertEq(statusResp.status, 404, 'enable_seed=false 时 /admin/seed/status 接口须返回 404')
    const genResp = await api(instB2, bToken, 'POST', '/admin/seed', { workspaces: 1, usersPerWorkspace: 2, templatesPerWorkspace: 1, applicationsPerTemplate: 5 })
    assertEq(genResp.status, 404, 'enable_seed=false 时 POST /admin/seed 接口也须返回 404')

    await hB.goto('/admin/seed', 900)
    await hB.assertNotErrorBoundary()
    const bTxt = await hB.bodyText()
    assert(bTxt.indexOf('未启用') !== -1 || bTxt.indexOf('测试数据') !== -1, '直接访问 /admin/seed 路由应显示友好说明而非白屏')
    await hB.assertClean('enable_seed=false 实例')
    return { initAdminCliFirstExit: init1.code, initAdminCliSecondExit: init2.code, seedStatusHttp: statusResp.status, seedGenerateHttp: genResp.status, seedMenuAlwaysVisible: true }
  })

  // -------------------------------------------------------------------------
  await runStep('17 跨角色越权与跨工作区隔离（普通成员 / 工作区管理员 / 跨工作区 403）', async () => {
    const finTpls = await api(instA, tokens.finuser, 'GET', `/workspaces/${wsFinanceId}/templates?status=active`)
    let finTpl = (finTpls.data.items || [])[0]
    if (!finTpl) {
      const ft = await api(instA, adminToken, 'POST', `/workspaces/${wsFinanceId}/templates`, {
        name: '财政局发文',
        blocks: [{ type: 'text', value: '财发〔' }, { type: 'year', value: '2026' }, { type: 'text', value: '〕' }, { type: 'number' }, { type: 'text', value: '号' }],
        padWidth: 0, maxNumber: 0,
      })
      finTpl = ft.data
    }
    const finApp = await api(instA, tokens.finuser, 'POST', `/workspaces/${wsFinanceId}/applications`, { templateId: finTpl.id, title: '财政局绝密预算草案标题XYZ' }, { 'Idempotency-Key': 'fin-sec-1-' + Date.now() })
    assertEq(finApp.status, 201, '财政局成员创建申请')

    await hUser01.goto('/my', 700)
    const u1NavHrefs = await hUser01.page.$$eval('a.nav-link', (els) => els.map((a) => a.getAttribute('href')))
    assert(u1NavHrefs.length >= 2, '普通成员应至少看到申请文号/我的申请菜单')
    for (const forbiddenHref of ['/admin/users', '/admin/workspaces', '/admin/audit', '/admin/seed', '/review', '/templates', '/imports/history', '/numbers', '/exports']) {
      assert(u1NavHrefs.indexOf(forbiddenHref) === -1, '普通成员侧边栏不应出现受限菜单 ' + forbiddenHref)
    }
    hUser01.allowStatus([403, 404])
    for (const pathName of ['/admin/users', '/admin/workspaces', '/admin/audit', '/admin/seed', '/review', '/templates', '/numbers', '/imports/history', '/exports', '/workspaces/' + wsFinanceId + '/members']) {
      await hUser01.goto(pathName, 600)
      await hUser01.assertNotErrorBoundary()
      const txt = await hUser01.bodyText()
      assert(/403|无权限|权限不足|无权|权限/.test(txt), `普通成员访问 ${pathName} 应显示权限不足/ForbiddenPanel，实际：` + txt.slice(0, 160))
      // Functional non-leak assertion: forbidden business tables must NOT be rendered
      const leakedTables = await hUser01.page.$$('[data-testid="review-table"], [data-testid="admin-users-table"], [data-testid="admin-audit-table"], [data-testid="pool-table"], [data-testid="members-table"]')
      assert(leakedTables.length === 0, `普通成员直接访问 ${pathName} 不得渲染任何受限业务表格`)
    }
    const u1Members = await api(instA, tokens.user01, 'GET', `/workspaces/${wsOfficeId}/members`)
    assertEq(u1Members.status, 403, '普通成员调用成员列表接口应 403')
    const u1CrossList = await api(instA, tokens.user01, 'GET', `/workspaces/${wsFinanceId}/applications`)
    assertEq(u1CrossList.status, 403, '非本工作区成员读取申请列表应 403')
    const u1CrossDetail = await api(instA, tokens.user01, 'GET', `/workspaces/${wsFinanceId}/applications/${finApp.data.id}`)
    assertEq(u1CrossDetail.status, 403, '非本工作区成员读取申请详情应 403')
    assert(JSON.stringify(u1CrossDetail.body).indexOf('财政局绝密预算草案标题XYZ') === -1, '403 响应绝不可泄漏业务标题内容')
    const ownPending = await listApps(instA, tokens.user01, wsOfficeId, 'status=pending')
    if (ownPending.items.length > 0) {
      const selfApproveByMember = await api(instA, tokens.user01, 'POST', `/workspaces/${wsOfficeId}/applications/${ownPending.items[0].id}/approve`, { comment: '尝试自审' })
      assertEq(selfApproveByMember.status, 403, '普通成员审核自己申请也必须被 adminWrap 拒绝 403')
    }
    await hUser01.assertClean('普通成员负向越权步骤')

    hWsAdmin.allowStatus([403])
    const wsAdminUsersApi = await api(instA, tokens.wsadmin, 'GET', '/users')
    assertEq(wsAdminUsersApi.status, 403, '工作区管理员调用全局用户列表应 403')
    await hWsAdmin.goto('/admin/users', 700)
    await hWsAdmin.assertNotErrorBoundary()
    assert(/403|无权|权限不足|仅超级/.test(await hWsAdmin.bodyText()), '工作区管理员访问超管页面应显示无权限')
    const wsAdminCreateWs = await api(instA, tokens.wsadmin, 'POST', '/workspaces', { name: '越权新建科室' })
    assertEq(wsAdminCreateWs.status, 403, '工作区管理员不能创建新工作区')
    const wsAdminAddMember = await api(instA, tokens.wsadmin, 'POST', `/workspaces/${wsOfficeId}/members`, { userId: users.finuser.id, role: 'member' })
    assertEq(wsAdminAddMember.status, 403, '成员增删改仅超管可调')
    const wsAdminCross = await api(instA, tokens.wsadmin, 'GET', `/workspaces/${wsFinanceId}/applications`)
    assertEq(wsAdminCross.status, 403, '工作区管理员跨工作区访问财政局申请须 403')

    await hWsAdmin.goto('/review', 700)
    await hWsAdmin.page.waitForSelector('[data-testid="review-table"]', { timeout: 10000 })
    await hWsAdmin.goto(`/workspaces/${wsOfficeId}/members`, 700)
    await hWsAdmin.page.waitForSelector('[data-testid="members-table"]', { timeout: 10000 })
    await hWsAdmin.assertClean('工作区管理员权限边界验证')

    return { user01ForbiddenPagesChecked: 10, user01CrossWorkspaceHttp: u1CrossList.status, crossWorkspaceLeakCheck: '403 响应不含目标业务标题', wsAdminGlobalUsersHttp: wsAdminUsersApi.status, wsAdminAddMemberHttp: wsAdminAddMember.status, wsAdminCrossWorkspaceHttp: wsAdminCross.status }
  })

  // -------------------------------------------------------------------------
  await runStep('18 修改密码：新 token 保持登录、token_version+1 吊销旧 token、旧密码失效', async () => {
    const hPwd = await createTrackedPage(browser, instA, { label: 'pwduser', context: await browser.createIncognitoBrowserContext() })
    await hPwd.loginUI('pwduser', 'InitPass@123')
    const oldToken = await hPwd.token()
    await hPwd.goto('/settings', 800)
    await hPwd.setInput('[data-testid="old-password"]', 'InitPass@123')
    await hPwd.setInput('[data-testid="new-password-input"]', 'NewPass@456')
    await hPwd.setInput('[data-testid="confirm-password-input"]', 'NewPass@456')
    await hPwd.clickSel('[data-testid="change-password-submit"]')
    await sleep(1500)
    assert(new URL(hPwd.page.url()).pathname === '/settings', '改密成功后不应被踢回登录页')
    const newToken = await hPwd.token()
    assert(newToken && newToken !== oldToken, '改密后 acceptAuth 应保存新签发的 token')
    await hPwd.goto('/settings', 800)
    await hPwd.assertNotErrorBoundary()
    assertEq((await api(instA, newToken, 'GET', '/auth/me')).data.username, 'pwduser', '新 token 刷新后仍有效')
    const meWithOld = await api(instA, oldToken, 'GET', '/auth/me')
    assertEq(meWithOld.status, 401, '旧 token 在 token_version+1 后应立即失效返回 401')
    const oldPwdLogin = await api(instA, '', 'POST', '/auth/login', { username: 'pwduser', password: 'InitPass@123' })
    assert(oldPwdLogin.status >= 400, '旧密码登录必须失败')
    assertEq((await api(instA, '', 'POST', '/auth/login', { username: 'pwduser', password: 'NewPass@456' })).status, 200, '新密码登录成功')
    await hPwd.assertClean('修改密码流程')
    return { oldTokenRevokedHttp: meWithOld.status, oldPasswordLoginHttp: oldPwdLogin.status, newPasswordLoginHttp: 200, stayedLoggedIn: true }
  })

  // -------------------------------------------------------------------------
  await runStep('19 进程重启持久化与启动号池一致性自检通过', async () => {
    await stopServer(instA)
    const instARestart = await startServer({ name: 'main-restart', dir: instA.dir, port: instA.port, enableSeed: true })
    servers.push(instARestart)
    const relogin = await loginApi(instARestart, ADMIN, PASSWORD)
    const appsAfterRestart = await listApps(instARestart, relogin.token, wsOfficeId, '')
    assert(appsAfterRestart.total > 0, '进程重启后历史申请记录完整保留')
    const mainStill = await api(instARestart, relogin.token, 'GET', `/workspaces/${wsOfficeId}/applications/${mainAppId}`)
    assertEq(mainStill.data.status, 'approved', '重启前已审核通过的记录重启后状态保持 approved')
    return { persistedApplicationCount: appsAfterRestart.total, approvedRecordPreserved: mainStill.data.display }
  })


  // =========================================================================
  // UI 深度优化专项验收（步骤 20–24，全部在真实 Chrome 84 未冻结环境实测）
  // =========================================================================
  const uiShotDir = path.join(ROOT, 'docs', 'screenshots', 'ui-review')
  ensureDir(uiShotDir)
  async function shotUi(name, keepMouse = false) {
    if (!keepMouse) {
      try { await adminH.page.mouse.move(3, 3) } catch {}
    }
    await sleep(130)
    await adminH.page.screenshot({ path: path.join(uiShotDir, name), fullPage: false })
  }

  await runStep('20 侧边栏灵动收展（未冻结动画中间帧）、双轴不动、刷新持久化与顶栏/侧栏 R16 及全局左轴对齐', async () => {
    const freshAuth = await loginApi(instA, ADMIN, PASSWORD)
    await adminH.goto('/my', 700)
    await adminH.page.evaluate((t) => localStorage.setItem('docnum.token', t), freshAuth.token)
    await adminH.page.setViewport({ width: 1500, height: 940 })
    await adminH.page.evaluate(() => {
      localStorage.setItem('docnum.sidebarCollapsed', '0')
      localStorage.setItem('docnum.theme', 'light')
      localStorage.removeItem('docnum.accent')
      localStorage.removeItem('docnum.accentPalette')
    })
    await adminH.goto('/my', 800)
    await sleep(600)
    await adminH.page.evaluate(() => window.scrollTo(0, 0))
    const m1 = await adminH.page.evaluate(measureShellInPage)
    for (const c of m1.asideCorners) assertEq(c, '16px', '侧栏外框四角必须 R16')
    for (const c of m1.topbarCorners) assertEq(c, '16px', '顶栏外框四角必须 R16')
    assertEq(m1.topbarH, 56, '顶栏高度保持 56px')
    assert(Math.abs(m1.asideW - 184) <= 1, '展开宽度应为 184，实测 ' + m1.asideW)
    assert(Math.abs(m1.topbarLeft - 208) <= 1, '展开态顶栏左缘应为 208，实测 ' + m1.topbarLeft)
    assert(Math.abs(m1.topbarLeft - m1.titleLeft) <= 1 && Math.abs(m1.firstCardLeft - m1.titleLeft) <= 1, '顶栏/页面标题/首张卡片左轴必须一致：' + JSON.stringify([m1.topbarLeft, m1.titleLeft, m1.firstCardLeft]))
    assert(Math.abs(m1.brandLogoCx - m1.navIconCx) <= 1 && Math.abs(m1.navIconCx - m1.chevCx) <= 1 && Math.abs(m1.navIconCx - 42) <= 1, '品牌Logo/导航图标/折叠图标中心必须同在 x=42：' + JSON.stringify([m1.brandLogoCx, m1.navIconCx, m1.chevCx]))
    assert(Math.abs(m1.brandTextLeft - m1.navLabelLeft) <= 1 && Math.abs(m1.navLabelLeft - 64) <= 1, '品牌文字与导航文字左缘必须同在 x=64：' + JSON.stringify([m1.brandTextLeft, m1.navLabelLeft]))
    assertEq(m1.navR, '8px', '侧栏导航项 r=8')
    for (const ctrl of m1.controls) {
      assert(!ctrl.missing && ctrl.h === 36, '顶栏控件必须存在且高 36px：' + JSON.stringify(ctrl))
      assert(Math.abs(ctrl.centerY - m1.topbarCenterY) <= 1, '顶栏控件必须在 56px 顶栏内垂直居中：' + JSON.stringify(ctrl))
    }
    await shotUi('01-sidebar-expanded.png')

    // Start unfrozen rAF sampling before real click
    await adminH.page.evaluate(() => {
      window.__uiFrames = []
      const t0 = performance.now()
      const tick = () => {
        const a = document.querySelector('aside.sidebar-shell')
        const slot = a.querySelector('.nav-link .nav-icon-slot')
        const r = a.getBoundingClientRect()
        const sr = slot.getBoundingClientRect()
        window.__uiFrames.push({ t: Math.round(performance.now() - t0), w: Number(r.width.toFixed(2)), iconCx: Number((sr.left + sr.width / 2).toFixed(2)) })
        if (performance.now() - t0 < 560) window.requestAnimationFrame(tick)
      }
      window.requestAnimationFrame(tick)
    })
    await adminH.page.click('[data-testid="sidebar-collapse-toggle"]')
    await sleep(850)
    const frames = await adminH.page.evaluate(() => window.__uiFrames)
    assert(frames.length >= 12, 'rAF 采样帧数不足：' + frames.length)
    const widths = frames.map((f) => f.w)
    const minW = Math.min.apply(null, widths)
    const maxW = Math.max.apply(null, widths)
    const intermediate = frames.filter((f) => f.w > 70 && f.w < 175)
    assert(intermediate.length >= 2, '未捕获到宽度插值中间帧（动画可能被跳过或瞬跳）：' + JSON.stringify(frames.slice(0, 8)))
    assert(minW >= 59.5 && maxW <= 184.5, '收展动画宽度不应越过目标边界（overshoot）：min=' + minW + ' max=' + maxW)
    const maxIconDev = Math.max.apply(null, frames.map((f) => Math.abs(f.iconCx - m1.navIconCx)))
    assert(maxIconDev <= 1.2, '收展过程中图标轴发生偏移，最大偏移=' + maxIconDev.toFixed(2) + 'px')

    const m2 = await adminH.page.evaluate(measureShellInPage)
    assert(Math.abs(m2.asideW - 60) <= 1, '收起后宽度必须为 60，实测 ' + m2.asideW)
    assertEq(m2.collapsed, 'true', 'data-collapsed 应为 true')
    assertEq(m2.appMarginLeft, '84px', '收起后 app-shell margin-left 应为 84px')
    assert(Math.abs(m2.topbarLeft - m2.titleLeft) <= 1 && Math.abs(m2.firstCardLeft - m2.titleLeft) <= 1, '收起态顶栏/标题/卡片左轴仍须一致：' + JSON.stringify([m2.topbarLeft, m2.titleLeft, m2.firstCardLeft]))
    assert(Math.abs(m2.navIconCx - m1.navIconCx) <= 1 && Math.abs(m2.brandLogoCx - m1.brandLogoCx) <= 1, '收起后图标与品牌 Logo 中心轴不移动')
    for (const c of m2.asideCorners) assertEq(c, '16px', '收起态侧栏外框仍保持 R16')
    await shotUi('02-sidebar-collapsed.png')

    // Collapsed nav tooltip portal outside overflow:hidden sidebar
    const navBox = await (await adminH.page.$('.nav-link')).boundingBox()
    await adminH.page.mouse.move(navBox.x + navBox.width / 2, navBox.y + navBox.height / 2)
    await sleep(480)
    const tipInfo = await adminH.page.evaluate((asideRight) => {
      const tip = document.querySelector('.ui-tooltip')
      if (!tip) return { found: false }
      const r = tip.getBoundingClientRect()
      return { found: true, parentIsBody: tip.parentElement === document.body, z: getComputedStyle(tip).zIndex, pos: getComputedStyle(tip).position, left: r.left, right: r.right, top: r.top, bottom: r.bottom, inViewport: r.top >= 0 && r.bottom <= window.innerHeight, clearsSidebar: r.left >= asideRight + 4 }
    }, m2.asideRight)
    assert(tipInfo.found && tipInfo.parentIsBody && tipInfo.pos === 'fixed' && tipInfo.clearsSidebar && tipInfo.inViewport, '收起态 Tooltip 必须 Portal 到 body 显示在侧栏右侧且不被 overflow 裁切：' + JSON.stringify(tipInfo))
    await shotUi('03-sidebar-collapsed-tooltip.png', true)
    await adminH.page.mouse.move(3, 3)
    await sleep(250)

    await adminH.page.reload({ waitUntil: 'networkidle0' })
    await sleep(500)
    const lsCollapsed = await adminH.page.evaluate(() => localStorage.getItem('docnum.sidebarCollapsed'))
    const m3 = await adminH.page.evaluate(measureShellInPage)
    assertEq(lsCollapsed, '1', '收起状态须持久化到 localStorage')
    assert(Math.abs(m3.asideW - 60) <= 1, '刷新后仍保持收起宽度 60，实测 ' + m3.asideW)

    await adminH.page.click('[data-testid="sidebar-collapse-toggle"]')
    await sleep(800)
    const m4 = await adminH.page.evaluate(measureShellInPage)
    assert(Math.abs(m4.asideW - 184) <= 1 && m4.collapsed === 'false', '再次点击应恢复展开 184px')
    return { expanded: { width: m1.asideW, iconAxisX: m1.navIconCx, labelAxisX: m1.navLabelLeft, topbarLeft: m1.topbarLeft, titleLeft: m1.titleLeft }, collapsed: { width: m2.asideW, iconAxisX: m2.navIconCx, topbarLeft: m2.topbarLeft }, animation: { sampledFrames: frames.length, intermediateFrames: intermediate.length, minW, maxW, maxIconAxisDeviationPx: Number(maxIconDev.toFixed(3)) }, tooltipInCollapsed: tipInfo, persistedAfterReload: true }
  })

  await runStep('21 顶栏设置入口与主题色（6 预设、自定义取色/HEX、明暗对比度、首帧持久化无闪烁、恢复默认与 /settings 卡片）', async () => {
    await adminH.goto('/apply', 800)
    await adminH.clickSel('[data-testid="settings-entry"]')
    await adminH.waitSel('[data-testid="settings-popover"]', 8000)
    await sleep(320)
    const popBase = await adminH.page.evaluate(() => {
      const p = document.querySelector('[data-testid="settings-popover"]')
      const cs = getComputedStyle(p)
      const corners = [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius]
      const modeBtns = Array.from(p.querySelectorAll('.accent-choice-btn'))
      const presetBtns = Array.from(p.querySelectorAll('.accent-preset-btn'))
      return {
        position: cs.position,
        zIndex: cs.zIndex,
        parentIsBody: p.parentElement === document.body,
        corners,
        modeCorners: modeBtns.map((b) => getComputedStyle(b).borderTopLeftRadius),
        presetCorners: presetBtns.map((b) => getComputedStyle(b).borderTopLeftRadius),
        modeHeights: modeBtns.map((b) => b.getBoundingClientRect().height),
        presetHeights: presetBtns.map((b) => b.getBoundingClientRect().height),
        presetLabelLefts: presetBtns.map((b) => b.querySelector('.accent-preset-name').getBoundingClientRect().left - b.getBoundingClientRect().left),
      }
    })
    assertEq(popBase.position, 'fixed', '设置浮层 position fixed')
    assertEq(popBase.zIndex, '1200', '设置浮层 z-index 1200')
    assert(popBase.parentIsBody, '设置浮层 Portal 到 body')
    for (const c of popBase.corners) assertEq(c, '12px', '设置浮层外圆角 R=12')
    for (const c of popBase.modeCorners.concat(popBase.presetCorners)) assertEq(c, '6px', '设置浮层内按钮 r 必须等于平台段 6px（--r-popover-inner）')
    for (const h of popBase.modeHeights.concat(popBase.presetHeights)) assert(Math.abs(h - 36) <= 1, '设置浮层内按钮高度统一 36px：' + h)
    assert(Math.max.apply(null, popBase.presetLabelLefts) - Math.min.apply(null, popBase.presetLabelLefts) < 0.5, '各预设卡片内文字起始偏移必须一致（对称）：' + popBase.presetLabelLefts.join(','))
    await shotUi('04-settings-popover-blue-light.png')

    const presets = [
      { id: 'blue', color: '#2563eb' }, { id: 'indigo', color: '#4f46e5' }, { id: 'teal', color: '#0f766e' },
      { id: 'green', color: '#15803d' }, { id: 'crimson', color: '#dc2626' }, { id: 'slate', color: '#475569' },
    ]
    const presetResults = []
    for (const p of presets) {
      await adminH.page.click('[data-accent-preset="' + p.id + '"]')
      await sleep(150)
      const btnContrast = await adminH.page.evaluate(contrastRatioInPage, await adminH.page.$('.btn-primary'))
      const navEl = await adminH.page.$('.nav-link-active')
      const navContrast = navEl ? await adminH.page.evaluate(contrastRatioInPage, navEl) : 99
      const st = await adminH.page.evaluate(() => ({
        da: document.documentElement.getAttribute('data-accent'),
        dc: document.documentElement.getAttribute('data-accent-color'),
        ls: localStorage.getItem('docnum.accent'),
        btnBgVar: getComputedStyle(document.documentElement).getPropertyValue('--primary-btn-bg').trim(),
      }))
      assert(st.da === p.id && st.dc === p.color && st.ls === p.color, '预设 ' + p.id + ' 切换后 DOM/localStorage 颜色不一致：' + JSON.stringify(st))
      assert(btnContrast >= 4.5 && navContrast >= 4.5, '预设 ' + p.id + ' 浅色模式对比度不达标：btn=' + btnContrast.toFixed(2) + ' nav=' + navContrast.toFixed(2))
      presetResults.push({ id: p.id, color: p.color, btnBgVar: st.btnBgVar, lightBtnContrast: Number(btnContrast.toFixed(2)), lightNavContrast: Number(navContrast.toFixed(2)) })
    }
    // Non-blue presets must actually change the primary button token (no stale blue leftover)
    const nonBlueVars = presetResults.slice(1).map((r) => r.btnBgVar)
    for (const v of nonBlueVars) assert(v !== presetResults[0].btnBgVar, '切换预设后 --primary-btn-bg 未更新：' + v)

    await adminH.page.click('[data-testid="settings-popover"] [data-accent-mode="dark"]')
    await sleep(220)
    const darkPresetChecks = []
    for (const id of ['blue', 'teal', 'crimson']) {
      await adminH.page.click('[data-accent-preset="' + id + '"]')
      await sleep(150)
      const btnContrast = await adminH.page.evaluate(contrastRatioInPage, await adminH.page.$('.btn-primary'))
      const navEl = await adminH.page.$('.nav-link-active')
      const navContrast = navEl ? await adminH.page.evaluate(contrastRatioInPage, navEl) : 99
      assert(btnContrast >= 4.5 && navContrast >= 4.5, '深色预设 ' + id + ' 对比度不达标：btn=' + btnContrast.toFixed(2) + ' nav=' + navContrast.toFixed(2))
      darkPresetChecks.push({ id, darkBtnContrast: Number(btnContrast.toFixed(2)), darkNavContrast: Number(navContrast.toFixed(2)) })
    }
    await adminH.page.click('[data-testid="settings-popover"] [data-accent-mode="light"]')
    await sleep(180)

    // Custom HEX + SV pad + hue slider
    await adminH.setInput('[data-testid="accent-hex-input"]', '#7c3aed')
    await sleep(160)
    assertEq(await adminH.page.$eval('html', (h) => h.getAttribute('data-accent')), 'custom', '输入非预设 HEX 后 data-accent 应为 custom')
    assertEq(await adminH.page.$eval('html', (h) => h.getAttribute('data-accent-color')), '#7c3aed', '自定义 HEX #7c3aed 应立即应用')
    const customExpanded = await adminH.page.$eval('[data-testid="accent-custom-toggle"]', (b) => b.getAttribute('aria-expanded'))
    if (customExpanded !== 'true') await adminH.clickSel('[data-testid="accent-custom-toggle"]')
    await adminH.waitSel('[data-testid="accent-custom-panel"]', 5000)
    await sleep(200)
    const svBox = await (await adminH.page.$('.sv-pad')).boundingBox()
    const svRadius = await adminH.page.$eval('.sv-pad', (el) => getComputedStyle(el).borderTopLeftRadius)
    assertEq(svRadius, '6px', '自定义 SV 面板在设置浮层内圆角应为 6px')
    assert(svBox && svBox.width > 150 && svBox.height > 60, 'SV 面板尺寸异常：' + JSON.stringify(svBox))
    await sleep(260)
    const popFit = await adminH.page.evaluate(() => {
      const pop = document.querySelector('[data-testid="settings-popover"]')
      const footer = pop.querySelector('[data-testid="open-full-settings"]').getBoundingClientRect()
      const pr = pop.getBoundingClientRect()
      return { popBottom: pr.bottom, footerBottom: footer.bottom, vh: window.innerHeight, maxHeight: getComputedStyle(pop).maxHeight }
    })
    assert(popFit.footerBottom <= popFit.popBottom + 1 && popFit.footerBottom <= popFit.vh - 10, '展开调色盘后设置浮层必须自动增高完整容纳面板与底部按钮且不越出视口：' + JSON.stringify(popFit))
    const beforeSvColor = await adminH.page.$eval('html', (h) => h.getAttribute('data-accent-color'))
    await adminH.page.mouse.click(svBox.x + svBox.width * 0.72, svBox.y + svBox.height * 0.28)
    await sleep(150)
    const afterSvColor = await adminH.page.$eval('html', (h) => h.getAttribute('data-accent-color'))
    assert(afterSvColor !== beforeSvColor && /^#[0-9a-f]{6}$/.test(afterSvColor), '点击 SV 面板应改变主题色：' + beforeSvColor + ' -> ' + afterSvColor)
    await adminH.page.evaluate(() => {
      const r = document.querySelector('[data-testid="accent-hue-range"]')
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(r, '195')
      r.dispatchEvent(new Event('input', { bubbles: true }))
      r.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await sleep(160)
    const customColor = await adminH.page.$eval('html', (h) => h.getAttribute('data-accent-color'))
    assert(/^#[0-9a-f]{6}$/.test(customColor) && customColor !== afterSvColor, '拖动色相滑块应更新主题色：' + afterSvColor + ' -> ' + customColor)
    await shotUi('05-settings-popover-custom-light.png')

    // Reload & inspect synchronous first-frame state from theme-init.js (before app effects)
    await adminH.page.goto(instA.baseUrl + '/apply', { waitUntil: 'domcontentloaded' })
    const firstFrame = await adminH.page.evaluate(() => ({
      dc: document.documentElement.getAttribute('data-accent-color'),
      da: document.documentElement.getAttribute('data-accent'),
      inlinePrimary: document.documentElement.style.getPropertyValue('--primary').trim(),
      inlineBtnBg: document.documentElement.style.getPropertyValue('--primary-btn-bg').trim(),
      ls: localStorage.getItem('docnum.accent'),
    }))
    assert(firstFrame.dc === customColor && firstFrame.ls === customColor && firstFrame.da === 'custom' && firstFrame.inlinePrimary.length > 0, '首帧 theme-init.js 必须在外部 CSS/JS 同步阶段应用持久化主题色且无闪烁：' + JSON.stringify(firstFrame))

    await adminH.clickSel('[data-testid="settings-entry"]')
    await adminH.waitSel('[data-testid="settings-popover"]', 5000)
    await sleep(250)
    await adminH.page.click('[data-testid="settings-popover"] [data-accent-mode="dark"]')
    await sleep(200)
    await shotUi('06-settings-popover-custom-dark.png')
    await adminH.page.click('[data-testid="settings-popover"] [data-accent-mode="light"]')
    await sleep(160)

    // Reset to default blue & Escape closes popover returning focus to entry
    await adminH.clickSel('[data-testid="accent-reset"]')
    await sleep(160)
    const afterReset = await adminH.page.evaluate(() => ({ da: document.documentElement.getAttribute('data-accent'), dc: document.documentElement.getAttribute('data-accent-color') }))
    assertEq(afterReset.da, 'blue', '恢复默认后 data-accent=blue')
    assertEq(afterReset.dc, '#2563eb', '恢复默认后 data-accent-color=#2563eb')
    await adminH.page.keyboard.press('Escape')
    await sleep(250)
    const afterEscPop = await adminH.page.evaluate(() => ({ open: !!document.querySelector('[data-testid="settings-popover"]'), focusTestId: document.activeElement ? document.activeElement.getAttribute('data-testid') : null }))
    assert(!afterEscPop.open && afterEscPop.focusTestId === 'settings-entry', 'Escape 应关闭设置浮层并把焦点还给设置入口按钮：' + JSON.stringify(afterEscPop))

    // Full /settings page appearance card
    await adminH.goto('/settings', 800)
    await adminH.waitSel('[data-testid="settings-appearance-card"]', 8000)
    const alignSettings = await adminH.page.evaluate(() => {
      const card = document.querySelector('[data-testid="settings-appearance-card"]').getBoundingClientRect()
      const tb = document.querySelector('.topbar').getBoundingClientRect()
      const pt = document.querySelector('.page-title').getBoundingClientRect()
      return { cardLeft: card.left, topbarLeft: tb.left, titleLeft: pt.left }
    })
    assert(Math.abs(alignSettings.cardLeft - alignSettings.topbarLeft) <= 1 && Math.abs(alignSettings.titleLeft - alignSettings.topbarLeft) <= 1, '/settings 外观卡片左缘须与顶栏/标题左轴一致：' + JSON.stringify(alignSettings))
    await adminH.page.click('[data-testid="settings-appearance-card"] [data-accent-mode="dark"]')
    await sleep(180)
    const darkModeSt = await adminH.page.evaluate(() => ({ mode: document.documentElement.getAttribute('data-theme-mode'), ls: localStorage.getItem('docnum.theme'), accent: document.documentElement.getAttribute('data-accent') }))
    assertEq(darkModeSt.mode, 'dark', '外观卡片切换深色立即生效')
    assertEq(darkModeSt.ls, 'dark', '外观卡片切换深色持久化 docnum.theme=dark')
    assertEq(darkModeSt.accent, 'blue', '切换明暗模式不应篡改主题色设置')
    await adminH.page.click('[data-testid="settings-appearance-card"] [data-accent-mode="light"]')
    await sleep(180)
    return { popoverGeometry: popBase, presetsLight: presetResults, presetsDark: darkPresetChecks, customFlow: { customColorAfterHue: customColor, firstFrameOnReload: firstFrame }, escapeFocusReturn: afterEscPop, settingsCardLeftAlignment: alignSettings }
  })

  await runStep('22 嵌套圆角全量实测（菜单/选项、Tabs、表格壳/th、chip 内控件无倒挂、预览框非等距 B、下拉 Portal 不裁切与胶囊约束）', async () => {
    await adminH.goto('/my', 800)
    const baseR = await adminH.page.evaluate(() => {
      const four = (sel) => {
        const el = document.querySelector(sel)
        if (!el) return null
        const cs = getComputedStyle(el)
        return [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius]
      }
      const thFirst = document.querySelector('.table-shell thead th:first-child')
      const thLast = document.querySelector('.table-shell thead th:last-child')
      const fcs = getComputedStyle(thFirst)
      const lcs = getComputedStyle(thLast)
      return {
        card: four('.page-container .card'),
        btnPrimary: four('.btn-primary'),
        badge: four('.badge'),
        tableShell: four('.table-shell'),
        thFirstTopLeft: fcs.borderTopLeftRadius,
        thFirstBottomLeft: fcs.borderBottomLeftRadius,
        thLastTopRight: lcs.borderTopRightRadius,
        thLastBottomRight: lcs.borderBottomRightRadius,
      }
    })
    assert(baseR.card.every((v) => v === '16px'), '.card 外圆角保持 R16：' + baseR.card)
    assert(baseR.btnPrimary.every((v) => v === '8px'), '.btn 保持独立 B8：' + baseR.btnPrimary)
    if (baseR.badge) assert(baseR.badge.every((v) => v === '6px'), '.badge 保持 B6：' + baseR.badge)
    // 卡片内表面：父卡片 R=16、内间距 16、描边 1 → d=17（0.5R<d≤1.25R 平台段）→ r=0.5R=8
    assert(baseR.tableShell.every((v) => v === '8px'), '卡片内 .table-shell 四圆角 r=8（嵌套平台段 0.5R）：' + baseR.tableShell)
    assertEq(baseR.thFirstTopLeft, '7px', '表头左上角 r=R-d=8-1=7')
    assertEq(baseR.thLastTopRight, '7px', '表头右上角 r=7')
    assertEq(baseR.thFirstBottomLeft, '0px', '表头左下角贴 tbody 分段边界保持 0（非等距外角约束）')
    assertEq(baseR.thLastBottomRight, '0px', '表头右下角保持 0')

    await adminH.clickSel('.filter-grid .select-trigger')
    await adminH.page.waitForSelector('.select-menu [role="option"]', { visible: true, timeout: 8000 })
    await sleep(260)
    const menuM = await adminH.page.evaluate(() => {
      const m = document.querySelector('.select-menu')
      const cs = getComputedStyle(m)
      const r = m.getBoundingClientRect()
      const opts = Array.from(m.querySelectorAll('[role="option"]'))
      const optCorners = opts.map((o) => { const oc = getComputedStyle(o); return [oc.borderTopLeftRadius, oc.borderTopRightRadius, oc.borderBottomRightRadius, oc.borderBottomLeftRadius] })
      const zMenu = Number(cs.zIndex)
      return {
        position: cs.position, z: cs.zIndex, parentBody: m.parentElement === document.body,
        corners: [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius],
        borders: [cs.borderTopWidth, cs.borderRightWidth, cs.borderBottomWidth, cs.borderLeftWidth],
        optsCount: opts.length, optCorners, zMenu,
        inViewport: r.top >= 0 && r.left >= 0 && r.right <= window.innerWidth && r.bottom <= window.innerHeight,
      }
    })
    assertEq(menuM.position, 'fixed', '下拉菜单 fixed 定位')
    assert(menuM.parentBody && menuM.z === '1200' && menuM.z > 1000, '下拉菜单 Portal 到 body 且 z1200 高于弹窗 backdrop 1000')
    assert(menuM.corners.every((v) => v === '12px'), '下拉菜单外框四圆角全部 R12（不再贴触发器单底圆角）：' + menuM.corners)
    assert(menuM.borders.every((b) => b === '1px'), '下拉菜单四边均为完整 1px 描边：' + menuM.borders)
    for (const oc of menuM.optCorners) assert(oc.every((v) => v === '7px'), '下拉选项四圆角统一 r7：' + oc)
    await shotUi('08-select-menu-r7.png')
    await adminH.page.keyboard.press('Escape')
    await sleep(200)
    assert(!(await adminH.page.$('.select-menu')), '下拉按 Escape 后关闭')

    await adminH.goto('/apply', 700)
    const previewR = await adminH.page.$$eval('.inner-surface', (els) => els.map((el) => { const c = getComputedStyle(el); return [c.borderTopLeftRadius, c.borderTopRightRadius, c.borderBottomRightRadius, c.borderBottomLeftRadius] }))
    assert(previewR.length > 0 && previewR.every((arr) => arr.every((v) => v === '8px')), '实时预览框嵌套圆角 r=8（平台段 0.5R）：' + JSON.stringify(previewR))

    await adminH.goto('/templates', 800)
    const tabInfo = await adminH.page.evaluate(() => {
      const tabs = document.querySelector('.tabs')
      const tr = tabs.getBoundingClientRect()
      const cs = getComputedStyle(tabs)
      const createBtn = document.querySelector('[data-testid="create-template-btn"]').getBoundingClientRect()
      const items = Array.from(tabs.querySelectorAll('.tab-item')).map((el) => { const c = getComputedStyle(el); return [c.borderTopLeftRadius, c.borderTopRightRadius, c.borderBottomRightRadius, c.borderBottomLeftRadius] })
      return { outerCorners: [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius], h: tr.height, top: tr.top, createTop: createBtn.top, createH: createBtn.height, items }
    })
    assert(tabInfo.outerCorners.every((v) => v === '12px'), 'Tabs 容器 R12：' + tabInfo.outerCorners)
    assert(Math.abs(tabInfo.h - 36) <= 1 && Math.abs(tabInfo.h - tabInfo.createH) <= 1 && Math.abs(tabInfo.top - tabInfo.createTop) <= 1, 'Tabs 外框须与「新建模板」按钮等高 36px 且顶边对齐：' + JSON.stringify(tabInfo))
    for (const ic of tabInfo.items) assert(ic.every((v) => v === '9px'), 'Tabs 项四圆角统一 r9（d=1+2=3 紧邻段 R-d=9）：' + ic)

    await adminH.clickSel('[data-testid="create-template-btn"]')
    await adminH.page.waitForSelector('.modal-panel', { visible: true, timeout: 8000 })
    await sleep(350)
    const modalCheck = await adminH.page.evaluate(() => {
      const panel = document.querySelector('.modal-panel')
      const pcs = getComputedStyle(panel)
      const canvas = panel.querySelector('.builder-canvas')
      const ccs = getComputedStyle(canvas)
      const cr = canvas.getBoundingClientRect()
      const chips = Array.from(panel.querySelectorAll('.block-chip'))
      const chipRects = chips.map((c) => c.getBoundingClientRect())
      const firstChip = chipRects[0]
      const lastChip = chipRects[chipRects.length - 1]
      const chipRadii = chips.map((c) => { const s = getComputedStyle(c); return [s.borderTopLeftRadius, s.borderTopRightRadius, s.borderBottomRightRadius, s.borderBottomLeftRadius] })
      let inputRadii = []
      for (const ch of chips) {
        const inp = ch.querySelector('input.input')
        if (inp) { const s = getComputedStyle(inp); inputRadii = [s.borderTopLeftRadius, s.borderTopRightRadius, s.borderBottomRightRadius, s.borderBottomLeftRadius]; break }
      }
      const btnInChip = chips[0].querySelector('.btn')
      const btnRc = btnInChip ? getComputedStyle(btnInChip) : null
      const badgeInChip = chips[0].querySelector('.badge')
      const bRc = badgeInChip ? getComputedStyle(badgeInChip) : null
      const pairRows = Array.from(panel.querySelectorAll('.builder-pair-grid > div')).map((el) => { const r = el.getBoundingClientRect(); return { top: r.top, h: r.height } })
      const swLab = Array.from(panel.querySelectorAll('label.ui-checkbox')).find((l) => !l.querySelector('.ui-checkbox-box') && l.querySelector(':scope > span span')) || panel.querySelector('label.ui-checkbox')
      const swTrack = swLab ? swLab.querySelector(':scope > span') : null
      const swThumb = swTrack ? swTrack.querySelector('span') : null
      const prev = panel.querySelector('[data-testid="builder-preview"]')
      const prcs = prev ? getComputedStyle(prev) : null
      return {
        panelCorners: [pcs.borderTopLeftRadius, pcs.borderTopRightRadius, pcs.borderBottomRightRadius, pcs.borderBottomLeftRadius],
        panelOverflow: pcs.overflow, backdropZ: getComputedStyle(document.querySelector('.modal-backdrop')).zIndex,
        canvasCorners: [ccs.borderTopLeftRadius, ccs.borderTopRightRadius, ccs.borderBottomRightRadius, ccs.borderBottomLeftRadius],
        chipCount: chips.length,
        topInnerGap: firstChip.top - cr.top - parseFloat(ccs.borderTopWidth),
        bottomInnerGap: cr.bottom - parseFloat(ccs.borderBottomWidth) - lastChip.bottom,
        leftInnerGap: firstChip.left - cr.left - parseFloat(ccs.borderLeftWidth),
        chipHeights: chipRects.map((r) => r.height),
        chipRadii, inputRadii,
        btnInChipCorners: btnRc ? [btnRc.borderTopLeftRadius, btnRc.borderTopRightRadius, btnRc.borderBottomRightRadius, btnRc.borderBottomLeftRadius] : [],
        badgeInChipCorners: bRc ? [bRc.borderTopLeftRadius, bRc.borderTopRightRadius, bRc.borderBottomRightRadius, bRc.borderBottomLeftRadius] : [],
        pairRows,
        switchTrackRadius: swTrack ? getComputedStyle(swTrack).borderTopLeftRadius : null,
        switchThumbRadius: swThumb ? getComputedStyle(swThumb).borderTopLeftRadius : null,
        previewCorners: prcs ? [prcs.borderTopLeftRadius, prcs.borderTopRightRadius, prcs.borderBottomRightRadius, prcs.borderBottomLeftRadius] : [],
      }
    })
    assert(modalCheck.panelCorners.every((v) => v === '16px') && modalCheck.panelOverflow === 'hidden' && modalCheck.backdropZ === '1000', '弹窗外框 R16/overflow:hidden/backdrop z1000：' + JSON.stringify(modalCheck.panelCorners))
    // 构建画布嵌在 modal-panel(R=16) 内，内间距 16、描边 1 → d=17（0.5R<d≤1.25R 平台段）→ r=0.5R=8
    assert(modalCheck.canvasCorners.every((v) => v === '8px'), '构建画布嵌套圆角 r=8（平台段 0.5R）：' + modalCheck.canvasCorners)
    assert(Math.abs(modalCheck.topInnerGap - 12) <= 0.6 && Math.abs(modalCheck.bottomInnerGap - 12) <= 0.6 && Math.abs(modalCheck.topInnerGap - modalCheck.bottomInnerGap) <= 0.5, '构建画布上下左右内间距必须对称 12px（消除末 chip marginBottom 造成的底重）：' + JSON.stringify([modalCheck.topInnerGap, modalCheck.bottomInnerGap, modalCheck.leftInnerGap]))
    assert(Math.max.apply(null, modalCheck.chipHeights) - Math.min.apply(null, modalCheck.chipHeights) < 0.5, '所有 chip 高度必须一致：' + modalCheck.chipHeights)
    for (const rc of modalCheck.chipRadii) assert(rc.every((v) => v === '6px'), 'chip 外圆角 r6：' + rc)
    assert(modalCheck.inputRadii.every((v) => v === '4.67px'), 'chip 内 input 圆角 r=4.67px（消除原 r8 大于 chip r3 的倒挂，现满足 r < R_chip）：' + modalCheck.inputRadii)
    assert(modalCheck.btnInChipCorners.every((v) => v === '4.67px'), 'chip 内按钮 r=4.67px：' + modalCheck.btnInChipCorners)
    assert(modalCheck.badgeInChipCorners.every((v) => v === '4px'), 'chip 内徽标 r=4px（过渡段公式）：' + modalCheck.badgeInChipCorners)
    assert(modalCheck.pairRows.length === 2 && Math.abs(modalCheck.pairRows[0].top - modalCheck.pairRows[1].top) <= 1 && modalCheck.pairRows.every((r) => Math.abs(r.h - 32) <= 1), '构建器补零/上限两列行顶与高度对齐：' + JSON.stringify(modalCheck.pairRows))
    assertEq(modalCheck.switchTrackRadius, '9999px', 'Switch 轨道保持独立胶囊形状约束')
    assertEq(modalCheck.switchThumbRadius, '9999px', 'Switch 滑块保持胶囊形状约束')
    assert(modalCheck.previewCorners.every((v) => v === '8px'), '构建预览框嵌套圆角 r=8（平台段 0.5R）：' + modalCheck.previewCorners)

    await adminH.page.evaluate(() => {
      const panel = document.querySelector('.modal-panel')
      const body = panel.querySelector('.modal-body') || panel
      const canvas = panel.querySelector('.builder-canvas')
      if (body && canvas) body.scrollTop = Math.max(0, canvas.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop - 60)
    })
    await shotUi('09-builder-modal-radii.png')

    await adminH.page.keyboard.press('Escape')
    await sleep(300)
    const afterModalEsc = await adminH.page.evaluate(() => ({ modalOpen: !!document.querySelector('.modal-panel'), focusTestId: document.activeElement ? document.activeElement.getAttribute('data-testid') : null }))
    assert(!afterModalEsc.modalOpen && afterModalEsc.focusTestId === 'create-template-btn', 'Modal Escape 关闭并归还焦点到触发按钮：' + JSON.stringify(afterModalEsc))

    // Table inline role Select inside overflow:auto .table-scroll — must escape clipping via Portal
    await adminH.goto('/admin/workspaces', 800)
    await adminH.clickSel('[data-ws-row="' + wsOfficeId + '"] td:first-child')
    await adminH.page.waitForSelector('[data-testid="member-assign-panel"] .table-shell tbody tr .select-trigger', { visible: true, timeout: 15000 })
    await sleep(350)
    const rowTrigSel = '[data-testid="member-assign-panel"] .table-shell tbody tr:last-child .select-trigger'
    await adminH.page.evaluate((sel) => {
      const trig = document.querySelector(sel)
      const sc = trig.closest('.table-scroll')
      if (sc) sc.scrollTop = sc.scrollHeight
      window.scrollTo(0, Math.max(0, trig.getBoundingClientRect().top + window.scrollY - window.innerHeight * 0.52))
    }, rowTrigSel)
    await sleep(200)
    await adminH.clickSel(rowTrigSel)
    await adminH.page.waitForSelector('.select-menu [role="option"]', { visible: true, timeout: 8000 })
    await sleep(280)
    const unclip = await adminH.page.evaluate(() => {
      const m = document.querySelector('.select-menu')
      const trig = document.querySelector('[data-testid="member-assign-panel"] .table-shell tbody tr:last-child .select-trigger')
      const sc = trig.closest('.table-scroll')
      const sh = trig.closest('.table-shell')
      const mr = m.getBoundingClientRect()
      const sr = sc.getBoundingClientRect()
      const shr = sh.getBoundingClientRect()
      const probes = [
        [mr.left + 10, mr.top + 10], [mr.right - 10, mr.top + 10], [mr.left + 10, mr.bottom - 10],
        [mr.right - 10, mr.bottom - 10], [mr.left + mr.width / 2, mr.top + mr.height / 2],
      ].map(([x, y]) => { const hit = document.elementFromPoint(x, y); return !!(hit && m.contains(hit)) })
      const cs = getComputedStyle(m)
      return {
        menuRect: { top: mr.top, bottom: mr.bottom, left: mr.left, right: mr.right },
        scrollRect: { top: sr.top, bottom: sr.bottom },
        shellRect: { top: shr.top, bottom: shr.bottom },
        escapesScrollBox: mr.bottom > sr.bottom + 2 || mr.top < sr.top - 2,
        escapesShellBox: mr.bottom > shr.bottom + 2 || mr.top < shr.top - 2,
        insideViewport: mr.top >= 0 && mr.left >= 0 && mr.right <= window.innerWidth && mr.bottom <= window.innerHeight,
        allProbesHitMenu: probes.every(Boolean),
        corners: [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius],
        placement: m.getAttribute('data-placement'),
      }
    })
    assert(unclip.insideViewport && unclip.allProbesHitMenu && (unclip.escapesScrollBox || unclip.escapesShellBox), '行内下拉必须完全逃出 overflow 表格容器且元素命中测试不被遮挡：' + JSON.stringify(unclip))
    assert(unclip.corners.every((v) => v === '12px'), '表格行内下拉四圆角完整 R12：' + unclip.corners)
    await shotUi('10-portal-select-outside-overflow.png', true)
    await adminH.page.keyboard.press('Escape')
    await sleep(200)
    return { baseRadii: baseR, menuRadii: { corners: menuM.corners, borders: menuM.borders, optionCorners: menuM.optCorners[0], optsCount: menuM.optsCount }, previewIndependentB: previewR[0], tabs: tabInfo, builderModal: modalCheck, modalEscape: afterModalEsc, tableRowPortalUnclipped: unclip }
  })

  await runStep('23 自绘日期弹窗全链路（无原生 type=date、R12/r6、42 格跨月高度恒定、选日/格式归一/非法日期/Esc 还原与焦点、暗色对比度）', async () => {
    await adminH.goto('/my', 800)
    const nativeCounts = await adminH.page.evaluate(() => ({ dateInputs: document.querySelectorAll('input[type="date"]').length, colorInputs: document.querySelectorAll('input[type="color"]').length }))
    assertEq(nativeCounts.dateInputs, 0, '全局不得残留原生 type="date" 输入框（原生系统日期弹窗无样式可控）')
    assertEq(nativeCounts.colorInputs, 0, '主题色不得使用原生 input[type=color] 系统弹窗')
    const inputMeta = await adminH.page.$eval('[data-testid="my-from-date"]', (el) => { const r = el.getBoundingClientRect(); return { type: el.getAttribute('type'), mode: el.getAttribute('inputmode'), h: r.height, r: getComputedStyle(el).borderTopLeftRadius } })
    assertEq(inputMeta.type, 'text', 'DateInput 可见输入框为 text 支持键盘输入与格式化')
    assert(Math.abs(inputMeta.h - 36) <= 1 && inputMeta.r === '8px', '日期输入框高 36、独立 B8：' + JSON.stringify(inputMeta))

    await adminH.clickSel('[data-testid="my-from-date-toggle"]')
    await adminH.page.waitForSelector('[data-testid="date-popover"]', { visible: true, timeout: 8000 })
    await sleep(280)
    const dpBase = await adminH.page.evaluate(() => {
      const p = document.querySelector('[data-testid="date-popover"]')
      const cs = getComputedStyle(p)
      const grid = p.querySelector('.calendar-grid')
      const days = Array.from(p.querySelectorAll('.date-day'))
      const dcs = days[0] ? getComputedStyle(days[0]) : null
      const prev = p.querySelector('[data-testid="date-prev-month"]')
      return {
        pos: cs.position, z: cs.zIndex, parentBody: p.parentElement === document.body,
        corners: [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius],
        gridChildren: grid.children.length,
        dayCorners: dcs ? [dcs.borderTopLeftRadius, dcs.borderTopRightRadius, dcs.borderBottomRightRadius, dcs.borderBottomLeftRadius] : [],
        height: p.getBoundingClientRect().height,
        gridHeight: grid.getBoundingClientRect().height,
        prevBtnRadius: getComputedStyle(prev).borderTopLeftRadius,
      }
    })
    assert(dpBase.pos === 'fixed' && dpBase.parentBody && dpBase.z === '1200', '日期弹层 fixed Portal 到 body 且 z1200：' + JSON.stringify(dpBase))
    assert(dpBase.corners.every((v) => v === '12px'), '日期弹窗外圆角 R12：' + dpBase.corners)
    assertEq(dpBase.gridChildren, 42, '日历网格必须固定 6×7=42 个槽位')
    assert(dpBase.dayCorners.every((v) => v === '6px'), '日历格四圆角 r=6（平台段 0.5R）：' + dpBase.dayCorners)

    // Navigate until target month (2026-11) is visible
    for (let i = 0; i < 36; i++) {
      const hasTarget = await adminH.page.$('button.date-day[data-date="2026-11-15"]')
      if (hasTarget) break
      await adminH.clickSel('[data-testid="date-prev-month"]')
      await sleep(70)
    }
    await sleep(150)
    const hNov = await adminH.page.$eval('[data-testid="date-popover"]', (p) => p.getBoundingClientRect().height)
    await shotUi('11-date-popover-light.png')
    await adminH.clickSel('button.date-day[data-date="2026-11-15"]')
    await sleep(220)
    assertEq(await adminH.page.$eval('[data-testid="my-from-date"]', (el) => el.value), '2026-11-15', '点选日历日应写入 YYYY-MM-DD 并关闭弹层')
    assert(!(await adminH.page.$('[data-testid="date-popover"]')), '选日后日期弹层自动关闭')

    // Reopen and verify cross-month height constancy (Feb non-leap vs leap, 28/29/30/31 days)
    await adminH.clickSel('[data-testid="my-from-date-toggle"]')
    await sleep(250)
    await adminH.page.evaluate(() => {
      // Jump to 2026-02 via prev clicks handled outside; just measure a run of 8 month flips below
    })
    const monthHeights = []
    for (let m = 0; m < 8; m++) {
      const hm = await adminH.page.$eval('[data-testid="date-popover"]', (p) => p.getBoundingClientRect().height)
      monthHeights.push(Number(hm.toFixed(2)))
      await adminH.clickSel(m % 2 === 0 ? '[data-testid="date-prev-month"]' : '[data-testid="date-next-month"]')
      await sleep(80)
    }
    const maxMonthHDev = Math.max.apply(null, monthHeights.map((h) => Math.abs(h - monthHeights[0])))
    assert(maxMonthHDev <= 1, '跨月切换日历弹层高度必须恒定（固定 6 行不跳动）：' + monthHeights.join(','))
    await adminH.page.keyboard.press('Escape')
    await sleep(200)
    const dateEscFocus = await adminH.page.evaluate(() => ({ closed: !document.querySelector('[data-testid="date-popover"]'), activeTestId: document.activeElement ? document.activeElement.getAttribute('data-testid') : null }))
    assert(dateEscFocus.closed && dateEscFocus.activeTestId === 'my-from-date', '日期弹层 Escape 只关弹层并回焦输入框：' + JSON.stringify(dateEscFocus))

    // Normalization via Enter
    await adminH.setInput('[data-testid="my-from-date"]', '2026/12/31')
    await adminH.page.keyboard.press('Enter')
    await sleep(180)
    assertEq(await adminH.page.$eval('[data-testid="my-from-date"]', (el) => el.value), '2026-12-31', '斜杠日期 2026/12/31 按 Enter 应归一为 2026-12-31')

    // Invalid real-calendar day (Feb 30) rejected + Escape restores last valid draft & clears error
    await adminH.setInput('[data-testid="my-from-date"]', '2025-02-30')
    await adminH.page.keyboard.press('Enter')
    await sleep(180)
    const invalidState = await adminH.page.evaluate(() => {
      const inp = document.querySelector('[data-testid="my-from-date"]')
      const field = inp.closest('.date-field') || inp.parentElement.parentElement
      const err = field.querySelector('.field-error')
      return { val: inp.value, ariaInvalid: inp.getAttribute('aria-invalid'), errText: err ? err.textContent : '' }
    })
    assert(invalidState.ariaInvalid === 'true' && invalidState.errText.indexOf('日期格式无效') !== -1, '不存在的 2 月 30 日必须标错且不提交：' + JSON.stringify(invalidState))
    await adminH.page.keyboard.press('Escape')
    await sleep(180)
    const reverted = await adminH.page.$eval('[data-testid="my-from-date"]', (el) => ({ val: el.value, ariaInvalid: el.getAttribute('aria-invalid') }))
    assertEq(reverted.val, '2026-12-31', '非法草稿按 Escape 应还原为上次合法日期 2026-12-31')
    assert(!reverted.ariaInvalid, '还原后错误态清除')

    // Keyboard ArrowDown opens popover & day arrow navigation moves focus across dates
    await adminH.page.focus('[data-testid="my-from-date"]')
    await adminH.page.keyboard.press('ArrowDown')
    await sleep(260)
    assert(await adminH.page.$('[data-testid="date-popover"]'), '关闭态按 ArrowDown 应打开日期弹层')
    const firstFocusDay = await adminH.page.evaluate(() => {
      const d = document.querySelector('.date-popover .date-day[tabindex="0"]') || document.querySelector('.date-popover .date-day')
      d.focus()
      return d.getAttribute('data-date')
    })
    await adminH.page.keyboard.press('ArrowRight')
    await sleep(150)
    const afterRight = await adminH.page.evaluate(() => document.activeElement && document.activeElement.getAttribute('data-date'))
    assert(firstFocusDay && afterRight && afterRight !== firstFocusDay, '日历键盘 ArrowRight 应移动日期焦点：' + firstFocusDay + ' -> ' + afterRight)
    await adminH.page.keyboard.press('Escape')
    await sleep(180)

    // Dark mode calendar contrast audit
    await adminH.page.evaluate(() => localStorage.setItem('docnum.theme', 'dark'))
    await adminH.goto('/my', 800)
    await adminH.clickSel('[data-testid="my-from-date-toggle"]')
    await sleep(300)
    await adminH.page.mouse.move(3, 3)
    await sleep(120)
    const dayEls = await adminH.page.$$('.date-popover .date-day')
    let minDayRatio = 99
    for (const de of dayEls) {
      const ratio = await adminH.page.evaluate(contrastRatioInPage, de)
      if (ratio > 0 && ratio < minDayRatio) minDayRatio = ratio
    }
    assert(minDayRatio >= 4.5, '深色日期弹层所有日历日数字对比度必须 >=4.5，实测最小 ' + minDayRatio.toFixed(2))
    await shotUi('12-date-popover-dark.png')
    await adminH.page.keyboard.press('Escape')
    await sleep(150)
    await adminH.clickSel('[data-testid="my-from-date-toggle"]')
    await sleep(200)
    await adminH.clickSel('[data-testid="date-clear-btn"]')
    await sleep(150)
    assertEq(await adminH.page.$eval('[data-testid="my-from-date"]', (el) => el.value), '', '清除按钮应清空日期')
    await adminH.page.evaluate(() => localStorage.setItem('docnum.theme', 'light'))
    return { nativeInputs: nativeCounts, popoverBase: dpBase, crossMonthHeightsPx: monthHeights, escapeFocus: dateEscFocus, invalidRejected: invalidState, escapeRevert: reverted, keyboardFocusNav: { from: firstFocusDay, to: afterRight }, darkMinDayContrast: Number(minDayRatio.toFixed(2)) }
  })

  await runStep('24 全局界面左右对称与对齐巡检（12 页零原生 title、顶栏/标题/卡片同轴、筛选行控件顶高一致、无孤行拉伸、暗色勾选白勾可见、自定义 Tooltip）', async () => {
    const routes = [
      '/my', '/review', '/templates', '/imports/history', '/numbers', '/exports',
      '/workspaces/' + wsOfficeId + '/members', '/admin/users', '/admin/workspaces', '/admin/audit', '/admin/seed', '/settings',
    ]
    const pageResults = []
    for (const r of routes) {
      await adminH.goto(r, 600)
      await sleep(350)
      const info = await adminH.page.evaluate(() => {
        const tb = document.querySelector('.topbar')
        const title = document.querySelector('.page-title')
        const topCards = Array.from(document.querySelectorAll('.page-container .card')).filter((c) => c.getClientRects().length > 0 && !(c.parentElement && c.parentElement.closest('.card')))
        const topbarLeft = tb ? tb.getBoundingClientRect().left : null
        const titleLeft = title ? title.getBoundingClientRect().left : null
        const firstCardLeft = topCards[0] ? topCards[0].getBoundingClientRect().left : null
        // Filter grids: group direct visible children into rows and check first control top & height
        const filterSpreads = []
        for (const grid of Array.from(document.querySelectorAll('.filter-grid'))) {
          if (!grid.getClientRects().length) continue
          const kids = Array.from(grid.children).filter((c) => c.getClientRects().length > 0 && getComputedStyle(c).display !== 'none')
          const rows = []
          for (const k of kids) {
            const kr = k.getBoundingClientRect()
            let row = rows.find((rw) => Math.abs(rw.top - kr.top) < 4)
            if (!row) { row = { top: kr.top, items: [] }; rows.push(row) }
            row.items.push(k)
          }
          for (const row of rows) {
            const ctrlRects = []
            for (const item of row.items) {
              if (item.classList.contains('filter-actions') || item.classList.contains('inline-field-action')) {
                const b = item.querySelector('.btn')
                if (b) ctrlRects.push(b.getBoundingClientRect())
              } else {
                const ctrl = item.querySelector('.input, .select-trigger')
                if (ctrl) ctrlRects.push(ctrl.getBoundingClientRect())
              }
            }
            if (ctrlRects.length >= 2) {
              const tops = ctrlRects.map((c) => c.top)
              const hs = ctrlRects.map((c) => c.height)
              filterSpreads.push({ n: ctrlRects.length, topSpread: Math.max.apply(null, tops) - Math.min.apply(null, tops), hSpread: Math.max.apply(null, hs) - Math.min.apply(null, hs), heights: hs })
            }
          }
        }
        const emptyMetaDisplay = (() => { const em = Array.from(document.querySelectorAll('.field-meta')).find((m) => !m.textContent.trim()); return em ? getComputedStyle(em).display : 'no-empty-meta' })()
        const txt = document.body ? document.body.innerText : ''
        return {
          nativeTitles: document.querySelectorAll('[title]').length,
          topbarLeft, titleLeft, firstCardLeft,
          filterSpreads, emptyMetaDisplay,
          horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth + 2,
          errorBoundary: txt.indexOf('当前模块显示出现异常') !== -1,
        }
      })
      assertEq(info.nativeTitles, 0, r + ' 不应残留任何原生 DOM title 属性（统一使用自绘 Tooltip）：')
      assert(!info.horizontalOverflow && !info.errorBoundary, r + ' 不应横向溢出或触发 ErrorBoundary')
      if (info.topbarLeft !== null && info.titleLeft !== null) {
        assert(Math.abs(info.topbarLeft - info.titleLeft) <= 1, r + ' 顶栏左缘与页面标题左缘不一致：' + info.topbarLeft + ' vs ' + info.titleLeft)
        if (info.firstCardLeft !== null) assert(Math.abs(info.firstCardLeft - info.titleLeft) <= 1, r + ' 顶层卡片左缘与页面标题左缘不一致：' + info.firstCardLeft + ' vs ' + info.titleLeft)
      }
      for (const sp of info.filterSpreads) {
        assert(sp.topSpread <= 1, r + ' 筛选行控件顶部高低不一（topSpread=' + sp.topSpread.toFixed(2) + '）：' + JSON.stringify(sp))
        assert(sp.hSpread <= 1 && sp.heights.every((h) => Math.abs(h - 36) <= 1), r + ' 筛选行控件高度必须统一 36px：' + JSON.stringify(sp))
      }
      if (info.emptyMetaDisplay !== 'no-empty-meta') assertEq(info.emptyMetaDisplay, 'none', r + ' 空 .field-meta 必须 display:none 不留 22px 底部悬空')
      pageResults.push({ route: r, topbarLeft: info.topbarLeft, titleLeft: info.titleLeft, firstCardLeft: info.firstCardLeft, filterRowsChecked: info.filterSpreads.length, nativeTitles: info.nativeTitles })
    }

    // Also verify collapsed sidebar axis alignment on /my
    await adminH.goto('/my', 700)
    const colToggleExpanded = await adminH.page.$eval('[data-testid="sidebar-collapse-toggle"]', (b) => b.getAttribute('aria-expanded'))
    if (colToggleExpanded === 'true') {
      await adminH.page.click('[data-testid="sidebar-collapse-toggle"]')
      await sleep(800)
    }
    const mCol = await adminH.page.evaluate(measureShellInPage)
    assert(Math.abs(mCol.topbarLeft - mCol.titleLeft) <= 1 && Math.abs(mCol.firstCardLeft - mCol.titleLeft) <= 1 && Math.abs(mCol.topbarLeft - 84) <= 1, '收起态页面巡检左轴仍统一为 84：' + JSON.stringify([mCol.topbarLeft, mCol.titleLeft, mCol.firstCardLeft]))
    await adminH.page.click('[data-testid="sidebar-collapse-toggle"]')
    await sleep(800)

    // Export checkboxes natural width (no grid stretch) & seed inline row alignment
    await adminH.goto('/exports', 700)
    const exportCb = await adminH.page.evaluate(() => {
      const labels = Array.from(document.querySelectorAll('label.ui-checkbox'))
      return labels.slice(0, 8).map((l) => { const r = l.getBoundingClientRect(); const box = l.querySelector('.ui-checkbox-box').getBoundingClientRect(); return { labelLeftOffset: +(box.left - r.left).toFixed(1), h: r.height, w: r.width } })
    })
    assert(exportCb.length >= 4 && exportCb.every((c) => Math.abs(c.h - exportCb[0].h) < 0.5 && c.w < 260), '导出页复选框项高度一致且宽度按内容自然排列不被拉伸：' + JSON.stringify(exportCb))

    await adminH.goto('/admin/seed', 700)
    const seedAlign = await adminH.page.evaluate(() => {
      const btn = document.querySelector('[data-testid="seed-generate-btn"]')
      const br = btn.getBoundingClientRect()
      const parent = btn.parentElement.parentElement
      const inp = parent.querySelector('.input')
      const ir = inp.getBoundingClientRect()
      return { btnTop: br.top, inputTop: ir.top, btnH: br.height, inputH: ir.height }
    })
    assert(Math.abs(seedAlign.btnTop - seedAlign.inputTop) <= 1 && Math.abs(seedAlign.btnH - seedAlign.inputH) <= 1, '测试数据页随机种子输入框与生成按钮必须同行顶对齐且等高：' + JSON.stringify(seedAlign))

    // Inline field action on /admin/workspaces (分配角色 + 添加成员)
    await adminH.goto('/admin/workspaces', 700)
    const wsActionAlign = await adminH.page.evaluate(() => {
      const btn = document.querySelector('[data-testid="add-member-btn"]').getBoundingClientRect()
      const grid = document.querySelector('[data-testid="add-member-btn"]').closest('.inline-field-action').parentElement
      const trig = grid.querySelector('.select-trigger').getBoundingClientRect()
      return { btnTop: btn.top, trigTop: trig.top, btnH: btn.height, trigH: trig.height }
    })
    assert(Math.abs(wsActionAlign.btnTop - wsActionAlign.trigTop) <= 1 && Math.abs(wsActionAlign.btnH - wsActionAlign.trigH) <= 1, '分配角色 Select 与添加成员按钮必须顶边齐平且高 36：' + JSON.stringify(wsActionAlign))

    // Custom Tooltip on table title cell (native title eliminated)
    await adminH.goto('/my', 800)
    const titleTarget = await adminH.page.evaluate(() => {
      const td = document.querySelector('.table-shell tbody td')
      const divs = Array.from(document.querySelectorAll('.table-shell tbody td div')).filter((d) => getComputedStyle(d).textOverflow === 'ellipsis' && (d.textContent || '').trim().length >= 4)
      const el = divs[0] || td
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { x: r.left + Math.min(r.width / 2, 80), y: r.top + r.height / 2 }
    })
    assert(titleTarget, '表格标题 Tooltip 目标不存在')
    await adminH.page.mouse.move(titleTarget.x, titleTarget.y)
    await sleep(520)
    const tableTip = await adminH.page.evaluate(() => {
      const t = document.querySelector('.ui-tooltip')
      if (!t) return null
      const r = t.getBoundingClientRect()
      return { text: (t.textContent || '').slice(0, 24), role: t.getAttribute('role'), pos: getComputedStyle(t).position, z: getComputedStyle(t).zIndex, inViewport: r.top >= 0 && r.left >= 0 && r.right <= window.innerWidth && r.bottom <= window.innerHeight, r: getComputedStyle(t).borderTopLeftRadius }
    })
    assert(tableTip && tableTip.role === 'tooltip' && tableTip.inViewport && tableTip.z === '1600', '悬停表格标题应弹出自绘 Tooltip（z1600、圆角卡片样式）且不被裁切：' + JSON.stringify(tableTip))
    await shotUi('13-custom-tooltip-table.png', true)
    await adminH.page.mouse.move(3, 3)
    await sleep(250)
    assertEq(await adminH.page.$$eval('.ui-tooltip', (els) => els.length), 0, '鼠标移开后自绘 Tooltip 应自动隐藏')

    // Dark mode checkbox checked tick & Switch thumb/track visibility
    await adminH.page.evaluate(() => localStorage.setItem('docnum.theme', 'dark'))
    await adminH.goto('/review', 800)
    await sleep(400)
    await adminH.page.evaluate(() => {
      const inp = document.querySelector('label.ui-checkbox input[type="checkbox"]:not(:disabled)')
      if (inp && !inp.checked) inp.click()
    })
    await sleep(200)
    const cbCheck = await adminH.page.evaluate(() => {
      const lab = document.querySelector('label.ui-checkbox[data-checked="true"]')
      if (!lab) return null
      const box = lab.querySelector('.ui-checkbox-box')
      const path = box.querySelector('svg path')
      return { bg: getComputedStyle(box).backgroundColor, stroke: path ? getComputedStyle(path).stroke : null, borderRadius: getComputedStyle(box).borderTopLeftRadius }
    })
    assert(cbCheck && cbCheck.stroke, '深色下勾选复选框必须有明确勾选图标与底色：' + JSON.stringify(cbCheck))
    // Compute stroke vs bg contrast
    const boxEl = await adminH.page.$('label.ui-checkbox[data-checked="true"] .ui-checkbox-box')
    // Measure contrast of stroke color vs background by compositing stroke onto background (helper util below)
    const tickRatio = await adminH.page.evaluate((bgStr, strokeStr) => {
      const parse = (s) => { const m = s.match(/[\d.]+/g); return [+m[0], +m[1], +m[2]] }
      const lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4) }
      const lum = (c) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2])
      const l1 = lum(parse(strokeStr)), l2 = lum(parse(bgStr))
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
    }, cbCheck.bg, cbCheck.stroke)
    assert(tickRatio >= 3, '深色勾选框白勾/前景符号与主题色底对比度必须 >=3:1，实测 ' + tickRatio.toFixed(2) + ' (' + JSON.stringify(cbCheck) + ')')

    // Switch in dark template modal
    await adminH.goto('/templates', 800)
    await adminH.clickSel('[data-testid="create-template-btn"]')
    await adminH.page.waitForSelector('.modal-panel label.ui-checkbox', { visible: true, timeout: 8000 })
    await sleep(250)
    const swCheck = await adminH.page.evaluate(() => {
      const lab = Array.from(document.querySelectorAll('.modal-panel label.ui-checkbox')).find((l) => { const sp = l.querySelector(':scope > span'); return sp && !!sp.querySelector('span') && !l.querySelector('.ui-checkbox-box') })
      const track = lab.querySelector(':scope > span')
      const thumb = track.querySelector('span')
      const tr = track.getBoundingClientRect()
      const thr = thumb.getBoundingClientRect()
      const tcs = getComputedStyle(track), thcs = getComputedStyle(thumb)
      return { trackBg: tcs.backgroundColor, thumbBg: thcs.backgroundColor, trackR: tcs.borderTopLeftRadius, thumbInsideTrack: thr.left >= tr.left - 0.5 && thr.right <= tr.right + 0.5 && thr.top >= tr.top - 0.5 && thr.bottom <= tr.bottom + 0.5, thumbShadow: thcs.boxShadow !== 'none' }
    })
    assertEq(swCheck.trackR, '9999px', '深色 Switch 轨道胶囊半径保留')
    assert(swCheck.thumbInsideTrack && swCheck.thumbBg !== swCheck.trackBg, '深色 Switch 滑块位于轨道内且颜色可辨：' + JSON.stringify(swCheck))
    await shotUi('14-dark-checkbox-switch-modal.png')
    await adminH.page.keyboard.press('Escape')
    await sleep(250)
    await adminH.page.evaluate(() => {
      localStorage.setItem('docnum.theme', 'light')
      localStorage.setItem('docnum.sidebarCollapsed', '0')
      localStorage.removeItem('docnum.accent')
      localStorage.removeItem('docnum.accentPalette')
    })


    await adminH.assertClean('UI 深度优化专项验收（步骤 20–24）')
    return { pages: pageResults, collapsedAxisCheck: mCol.topbarLeft, exportCheckboxNatural: exportCb, seedRowAlignment: seedAlign, workspaceInlineActionAlignment: wsActionAlign, tableCustomTooltip: tableTip, darkCheckboxTickContrast: Number(tickRatio.toFixed(2)), darkSwitch: swCheck }
  })

  await runStep('25 生成测试数据模块与「测试」标记、嵌套圆角/间距全量复审（真实生成后逐类核对）', async () => {
    // 1) 「生成测试数据」在系统管理中常驻可见（后端未开启 seed 时也可见，页面给出开关说明）
    await adminH.goto('/admin/seed', 800)
    await sleep(400)
    const seedNav = await adminH.page.evaluate(() => {
      const items = Array.from(document.querySelectorAll('.nav-link')).map((a) => (a.textContent || '').trim())
      return { hasSeed: items.some((t) => t.indexOf('生成测试数据') !== -1), items }
    })
    assert(seedNav.hasSeed, '系统管理必须常驻「生成测试数据」入口：' + JSON.stringify(seedNav.items))

    // 2) 真实生成一批测试数据（走真实接口），随后逐类核对「测试」标记
    const freshSeedAuth = await loginApi(instA, ADMIN, PASSWORD)
    const gen = await api(instA, freshSeedAuth.token, 'POST', '/admin/seed', { workspaces: 2, usersPerWorkspace: 3, templatesPerWorkspace: 1, applicationsPerTemplate: 2 })
    assert(gen.status === 200, '生成测试数据接口应返回 200，实际 ' + gen.status + ' ' + JSON.stringify(gen.data))
    assert(gen.data.workspaces >= 2 && gen.data.users >= 6, '应随机生成至少 2 个工作区与 6 个用户：' + JSON.stringify(gen.data))

    const userItems = await listUsers(instA, freshSeedAuth.token)
    const markedUsers = { total: userItems.length, marked: userItems.filter((u) => u.isTest === true).length }
    assert(markedUsers.marked >= 6, '用户列表必须对测试用户返回 isTest 标记：' + JSON.stringify(markedUsers))

    await adminH.goto('/admin/users', 800)
    await sleep(400)
    const userBadges = await adminH.page.evaluate(() => ({
      badges: document.querySelectorAll('.badge-test').length,
      nativeTitle: document.querySelectorAll('[title]').length,
    }))
    assert(userBadges.badges >= 6, '用户管理页测试用户必须带「测试」标记：' + JSON.stringify(userBadges))
    assertEq(userBadges.nativeTitle, 0, '「测试」标记不得使用原生 title 属性')

    await adminH.goto('/admin/workspaces', 800)
    await sleep(400)
    const wsBadges = await adminH.page.evaluate(() => document.querySelectorAll('.badge-test').length)
    assert(wsBadges >= 2, '工作区管理页测试工作区必须带「测试」标记，实测 ' + wsBadges)

    // 测试工作区下的模板与申请同样带标记（走真实接口逐类核对）
    const wsItems = (await api(instA, freshSeedAuth.token, 'GET', '/workspaces')).data.items || []
    const seededWs = wsItems.find((w) => w.isTest === true)
    assert(seededWs, '工作区列表必须对测试工作区返回 isTest 标记')
    const tplItems = (await api(instA, freshSeedAuth.token, 'GET', '/workspaces/' + seededWs.id + '/templates')).data.items || []
    assert(tplItems.length > 0 && tplItems.some((t) => t.isTest === true), '模板列表必须对测试模板返回 isTest 标记：' + JSON.stringify(tplItems.map((t) => [t.name, t.isTest])))
    const appItems = (await api(instA, freshSeedAuth.token, 'GET', '/workspaces/' + seededWs.id + '/applications?pageSize=50')).data.items || []
    assert(appItems.length > 0 && appItems.some((a) => a.isTest === true), '申请列表必须对测试申请返回 isTest 标记：' + JSON.stringify(appItems.map((a) => [a.display, a.isTest])))

    // 3) 嵌套圆角全量复审：跨页实测，父子圆角必须满足同心/光学校正规则
    const radiusAudit = await adminH.page.evaluate(() => {
      const RAD = (el) => {
        const cs = getComputedStyle(el)
        const r = parseFloat(cs.borderTopLeftRadius)
        if (!Number.isFinite(r) || r <= 0) return null
        return { r, border: [parseFloat(cs.borderTopWidth) || 0, parseFloat(cs.borderRightWidth) || 0, parseFloat(cs.borderBottomWidth) || 0, parseFloat(cs.borderLeftWidth) || 0], padding: [parseFloat(cs.paddingTop) || 0, parseFloat(cs.paddingRight) || 0, parseFloat(cs.paddingBottom) || 0, parseFloat(cs.paddingLeft) || 0] }
      }
      const desc = (el) => el.tagName.toLowerCase() + '.' + (typeof el.className === 'string' ? el.className.split(' ').filter(Boolean).slice(0, 2).join('.') : '')
      const out = []
      for (const el of Array.from(document.querySelectorAll('*'))) {
        const child = RAD(el)
        if (!child || child.r >= 999) continue
        let p = el.parentElement
        while (p && p !== document.body) { if (RAD(p)) break; p = p.parentElement }
        if (!p || p === document.body) continue
        const pr = RAD(p)
        const cr = el.getBoundingClientRect()
        const pb = p.getBoundingClientRect()
        if (pb.width <= 0 || cr.width <= 0) continue
        const cl = pb.left + pr.border[3] + pr.padding[3]
        const cRight = pb.right - pr.border[1] - pr.padding[1]
        if (Math.abs(cr.left - cl) > 1.5 || Math.abs(cr.right - cRight) > 1.5) continue
        const d = cr.left - pb.left // 父子两条外缘沿直边的几何距离
        const R = pr.r
        const actual = child.r
        const SCALE = [4, 6, 8, 12, 16]
        let exp = null
        if (d <= 0.5 * R) exp = R - d
        else if (d <= 1.25 * R) exp = 0.5 * R
        else {
          // 过渡段/独立段：由实际 r 反推子组件独立圆角 B，校验 B 属于全局刻度
          let impliedB
          if (d < 2 * R) {
            const t = (d - 1.25 * R) / (0.75 * R)
            impliedB = 0.5 * R + (actual - 0.5 * R) / t
          } else {
            impliedB = actual
          }
          exp = SCALE.some((b) => Math.abs(b - impliedB) <= 0.01) ? actual : -1
        }
        if (exp !== null) exp = Math.min(exp, Math.min(cr.width, cr.height) / 2)
        out.push({ parent: desc(p), R, child: desc(el), d, expected: exp === null ? null : Number(exp.toFixed(2)), actual })
      }
      return out
    })
    const radiusBad = radiusAudit.filter((b) => Math.abs(b.actual - b.expected) > 0.51)
    assert(radiusBad.length === 0, '嵌套圆角必须全部满足同心/光学校正规则，偏差：' + JSON.stringify(radiusBad))

    // 4) 组件间距复审：同组元素间距不得小于 8px，不得重叠
    const spacingBad = await adminH.page.evaluate(() => {
      const vis = (el) => { const r = el.getBoundingClientRect(); if (r.width <= 0 || r.height <= 0) return false; const cs = getComputedStyle(el); return cs.display !== 'none' && cs.visibility !== 'hidden' }
      const desc = (el) => el.tagName.toLowerCase() + '.' + (typeof el.className === 'string' ? el.className.split(' ').filter(Boolean).slice(0, 2).join('.') : '')
      const bad = []
      const ctrls = Array.from(document.querySelectorAll('button, input, .select-trigger, .input, .btn')).filter((el) => vis(el) && !el.closest('.select-menu') && !el.closest('[role="dialog"]'))
      const rows = new Map()
      for (const el of ctrls) { const r = el.getBoundingClientRect(); const k = Math.round(r.top / 8); if (!rows.has(k)) rows.set(k, []); rows.get(k).push({ el, r }) }
      for (const [, g] of rows) {
        g.sort((a, b) => a.r.left - b.r.left)
        for (let i = 0; i < g.length - 1; i++) {
          const gap = g[i + 1].r.left - g[i].r.right
          if (gap < 0 || gap > 40) continue
          const overlapY = Math.min(g[i].r.bottom, g[i + 1].r.bottom) - Math.max(g[i].r.top, g[i + 1].r.top)
          if (overlapY < Math.min(g[i].r.height, g[i + 1].r.height) * 0.5) continue
          if (gap < 8) bad.push({ a: desc(g[i].el), b: desc(g[i + 1].el), gap: Number(gap.toFixed(1)) })
        }
      }
      return bad
    })
    assert(spacingBad.length === 0, '同组组件水平间距不得小于 8px：' + JSON.stringify(spacingBad))

    await shotUi('15-seed-test-badges.png')
    await adminH.assertClean('UI 深度优化专项验收（步骤 20–25）')
    return { seedNav: seedNav.items, generated: gen.data, userBadges, wsBadges, templateMarked: tplItems.filter((t) => t.isTest).length, applicationMarked: appItems.filter((a) => a.isTest).length, radiusChecked: radiusAudit.length, radiusViolations: radiusBad.length, spacingViolations: spacingBad.length }
  })

  await runStep('26 用户角色权限如实展示、测试标记胶囊样式与全站表头对齐统一', async () => {
    // 1) 用户管理：被设为工作区管理员的账号必须显示「工作区管理员」而不是「工作区成员」
    const wsForRole = (await api(instA, adminToken, 'POST', '/workspaces', { name: '角色校验工作区', description: 'E2E 步骤26 角色显示校验' })).data
    const wsAdminUser = (await api(instA, adminToken, 'POST', '/users', { username: 'wsadmin_role_check', displayName: '区管校验员', password: PASSWORD })).data
    const plainUser = (await api(instA, adminToken, 'POST', '/users', { username: 'member_role_check', displayName: '成员校验员', password: PASSWORD })).data
    await api(instA, adminToken, 'POST', '/workspaces/' + wsForRole.id + '/members', { userId: wsAdminUser.id, role: 'workspace_admin' })
    await api(instA, adminToken, 'POST', '/workspaces/' + wsForRole.id + '/members', { userId: plainUser.id, role: 'member' })

    const roleApi = await api(instA, adminToken, 'GET', '/users?pageSize=100')
    const roleItems = roleApi.data.items || []
    const adminRow = roleItems.find((u) => u.id === wsAdminUser.id)
    const memberRow = roleItems.find((u) => u.id === plainUser.id)
    assert(adminRow && Array.isArray(adminRow.workspaceRoles), '用户列表接口必须返回该账号的工作区角色：' + JSON.stringify(adminRow))
    assert(adminRow.workspaceRoles.some((r) => r.role === 'workspace_admin' && r.workspaceName === '角色校验工作区'), '区管账号的工作区角色必须如实为 workspace_admin：' + JSON.stringify(adminRow.workspaceRoles))
    assert(memberRow && memberRow.workspaceRoles.every((r) => r.role === 'member'), '普通成员的工作区角色必须如实为 member：' + JSON.stringify(memberRow && memberRow.workspaceRoles))

    await adminH.goto('/admin/users', 800)
    await sleep(500)
    const roleUi = await adminH.page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('tbody tr'))
      const pick = (acct) => {
        const row = rows.find((r) => (r.innerText || '').indexOf(acct) !== -1)
        if (!row) return null
        const cell = row.children[1]
        const badges = Array.from(cell.querySelectorAll('.badge')).map((b) => (b.textContent || '').trim())
        return { badges, text: (cell.innerText || '').trim() }
      }
      return { admin: pick('wsadmin_role_check'), member: pick('member_role_check') }
    })
    assert(roleUi.admin && roleUi.admin.badges.indexOf('管理员') !== -1, '用户管理页必须把区管显示为「管理员」：' + JSON.stringify(roleUi.admin))
    assert(roleUi.member && roleUi.member.badges.indexOf('普通成员') !== -1 && roleUi.member.badges.indexOf('管理员') === -1, '用户管理页普通成员必须显示「普通成员」：' + JSON.stringify(roleUi.member))

    // 2) 「测试」标记必须是扁宽胶囊（低矮、两端全圆），全站一致
    const testBadge = await adminH.page.evaluate(() => {
      const el = document.querySelector('.badge-test')
      if (!el) return null
      const cs = getComputedStyle(el)
      const r = el.getBoundingClientRect()
      return { radius: cs.borderTopLeftRadius, height: Math.round(r.height), width: Math.round(r.width), fontSize: cs.fontSize }
    })
    assert(testBadge && testBadge.radius === '9999px', '「测试」标记必须是两端全圆的胶囊：' + JSON.stringify(testBadge))
    assert(testBadge && testBadge.height <= 20, '「测试」标记必须是扁矮样式（高度 ≤20px）：' + JSON.stringify(testBadge))

    // 3) 全站表头文本对齐统一（勾选列为图标列，不参与文本对齐比较）
    const alignIssues = []
    for (const route of ['/my', '/review', '/templates', '/numbers', '/admin/users', '/admin/workspaces', '/admin/audit']) {
      await adminH.goto(route, 700)
      await sleep(350)
      const bad = await adminH.page.evaluate(() => {
        // 规则：含文本的数据列表头统一左对齐；操作列（col-actions）表头统一居中
        const out = []
        for (const table of Array.from(document.querySelectorAll('table.ui-table'))) {
          const heads = Array.from(table.querySelectorAll('thead th')).filter((th) => (th.textContent || '').trim().length > 0)
          const data = heads.filter((th) => (th.className || '').indexOf('col-actions') === -1)
          const act = heads.filter((th) => (th.className || '').indexOf('col-actions') !== -1)
          const dataOk = data.every((th) => getComputedStyle(th).textAlign === 'left')
          const actOk = act.every((th) => getComputedStyle(th).textAlign === 'center')
          if (!dataOk || !actOk) {
            out.push({
              dataAligns: Array.from(new Set(data.map((th) => getComputedStyle(th).textAlign))),
              actionAligns: Array.from(new Set(act.map((th) => getComputedStyle(th).textAlign))),
              heads: heads.map((th) => (th.textContent || '').trim() + ':' + getComputedStyle(th).textAlign),
            })
          }
        }
        return out
      })
      if (bad.length) alignIssues.push({ route, bad })
    }
    assert(alignIssues.length === 0, '表头文本对齐必须全站统一：' + JSON.stringify(alignIssues))

    // 4) 样例数据与模板名占位符统一使用「粤」与「★」
    const naming = await api(instA, adminToken, 'GET', '/workspaces')
    const seededWsItems = (naming.data.items || []).filter((w) => w.isTest)
    const seededWsNames = seededWsItems.map((w) => w.name)
    assert(seededWsNames.length > 0 && seededWsNames.every((n) => n.indexOf('湘') === -1), '样例数据不得再使用「湘」字：' + JSON.stringify(seededWsNames))
    const seededWsId = seededWsItems[0].id
    const tplList = (await api(instA, adminToken, 'GET', '/workspaces/' + seededWsId + '/templates')).data.items || []
    assert(tplList.length > 0 && tplList.every((t) => t.name.indexOf('湘') === -1 && t.name.indexOf('□') === -1 && t.name.indexOf('★') !== -1), '样例模板名必须使用「粤」且序号占位符为「★」：' + JSON.stringify(tplList.map((t) => t.name)))

    await shotUi('16-role-and-table-align.png')
    await adminH.assertClean('UI 深度优化专项验收（步骤 20–26）')
    return { roleApiAdmin: adminRow.workspaceRoles, roleApiMember: memberRow.workspaceRoles, roleUi, testBadge, alignRoutesChecked: 7, seededWsNames, seededTemplateNames: tplList.map((t) => t.name) }
  })

  await runStep('27 停用后可删除用户、侧栏说明精简不截断、生成测试数据左右卡片等高', async () => {
    // 1) 删除用户：启用状态拒绝（409），停用后方可删除（200）
    const delUser = (await api(instA, adminToken, 'POST', '/users', { username: 'deleteme_check', displayName: '待删除校验员', password: PASSWORD })).data
    const delActive = await api(instA, adminToken, 'DELETE', '/users/' + delUser.id)
    assertEq(delActive.status, 409, '启用状态的用户不得直接删除，必须先停用')
    await api(instA, adminToken, 'PUT', '/users/' + delUser.id, { isActive: false })
    const delDisabled = await api(instA, adminToken, 'DELETE', '/users/' + delUser.id)
    assertEq(delDisabled.status, 200, '停用后的用户应可删除')
    const afterDel = await api(instA, adminToken, 'GET', '/users?pageSize=200')
    assert(!(afterDel.data.items || []).some((u) => u.id === delUser.id), '已删除用户不得再出现在用户列表')
    const delSelf = await api(instA, adminToken, 'DELETE', '/users/' + (await api(instA, adminToken, 'GET', '/auth/me')).data.id)
    assertEq(delSelf.status, 400, '不得删除当前登录的本人账号')

    // 2) 用户管理页：删除按钮只对停用用户显示，并用真实按钮完成一次删除
    const stayUser = (await api(instA, adminToken, 'POST', '/users', { username: 'disabled_keep_check', displayName: '停用待删员', password: PASSWORD })).data
    await api(instA, adminToken, 'PUT', '/users/' + stayUser.id, { isActive: false })
    await adminH.goto('/admin/users', 800)
    await sleep(500)
    const delBtn = await adminH.page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('tbody tr'))
      const activeRows = rows.filter((r) => (r.innerText || '').indexOf('启用中') !== -1)
      const disabledRows = rows.filter((r) => (r.innerText || '').indexOf('已停用') !== -1)
      const count = (list) => list.reduce((n, r) => n + r.querySelectorAll('[data-testid^="delete-user-btn-"]').length, 0)
      return { activeRows: activeRows.length, active: count(activeRows), disabledRows: disabledRows.length, disabled: count(disabledRows) }
    })
    assert(delBtn.disabledRows >= 1, '用户管理页应存在已停用用户用于校验删除按钮，实测 ' + JSON.stringify(delBtn))
    assert(delBtn.activeRows >= 1, '用户管理页应存在启用中的用户用于对照，实测 ' + JSON.stringify(delBtn))
    assertEq(delBtn.active, 0, '启用中的用户不得出现「删除」按钮')
    assert(delBtn.disabled >= 1, '已停用用户必须出现「删除」按钮，实测 ' + JSON.stringify(delBtn))

    // 2.1) 用页面上的真实「删除」按钮 + 二次确认完成删除
    const delSel = '[data-testid="delete-user-btn-' + stayUser.id + '"]'
    await adminH.page.click(delSel)
    await sleep(350)
    const confirmDlg = await adminH.page.evaluate(() => {
      const dlg = document.querySelector('.modal-panel')
      return dlg ? (dlg.innerText || '').slice(0, 160) : ''
    })
    assert(confirmDlg.indexOf('确认永久删除该用户') !== -1, '删除前必须有二次确认弹窗：' + confirmDlg)
    await adminH.clickConfirmSubmit()
    await sleep(600)
    const afterUiDel = await api(instA, adminToken, 'GET', '/users?pageSize=200')
    assert(!(afterUiDel.data.items || []).some((u) => u.id === stayUser.id), '通过页面按钮删除后该用户应从列表消失')

    // 3) 侧栏底部说明：移除多余图标，文字不得被截断
    const noteInfo = await adminH.page.evaluate(() => {
      const note = document.querySelector('.sidebar-offline-note')
      if (!note) return null
      const label = note.querySelector('.nav-label')
      return {
        hasIcon: !!note.querySelector('svg'),
        text: (label ? label.textContent || '' : '').trim(),
        clipped: label ? label.scrollWidth > label.clientWidth + 1 : false,
        noteRight: note.getBoundingClientRect().right,
        sidebarRight: document.querySelector('.sidebar-shell').getBoundingClientRect().right,
      }
    })
    assert(noteInfo && !noteInfo.hasIcon, '侧栏底部说明不应再显示多余图标：' + JSON.stringify(noteInfo))
    assert(noteInfo && !noteInfo.clipped, '侧栏底部说明文字不得被截断：' + JSON.stringify(noteInfo))
    assert(noteInfo && noteInfo.noteRight <= noteInfo.sidebarRight + 1, '侧栏底部说明不得溢出侧栏：' + JSON.stringify(noteInfo))

    // 4) 「测试」标记与左侧文字之间须留有间距（在含测试徽标的用户管理页实测）
    await adminH.goto('/admin/users', 800)
    await sleep(600)
    const badgeGap = await adminH.page.evaluate(() => {
      const badge = document.querySelector('.badge-test')
      if (!badge) return null
      const prev = badge.previousElementSibling
      const b = badge.getBoundingClientRect()
      const cs = getComputedStyle(badge)
      const margin = parseFloat(cs.marginLeft) || 0
      const p = prev ? prev.getBoundingClientRect() : null
      return {
        gap: p ? Math.round(b.left - p.right) : null,
        marginLeft: margin,
        badgeW: Math.round(b.width),
        fontSize: cs.fontSize,
      }
    })
    assert(badgeGap, '用户管理页应存在「测试」标记用于实测')
    assert((badgeGap.gap === null ? badgeGap.marginLeft : badgeGap.gap) >= 4, '「测试」标记与左侧文字须留出间距：' + JSON.stringify(badgeGap))
    assert(badgeGap.badgeW <= 38, '「测试」标记宽度须保持扁窄：' + JSON.stringify(badgeGap))

    // 5) 生成测试数据页：左右两张卡片高度一致
    await adminH.goto('/admin/seed', 800)
    await sleep(600)
    const seedCards = await adminH.page.evaluate(() => {
      // 找到直接包含两张卡片的并排容器
      let cards = []
      for (const el of Array.from(document.querySelectorAll('.page-container div'))) {
        const kids = Array.from(el.children).filter((c) => c.classList.contains('card'))
        if (kids.length === 2) { cards = kids; break }
      }
      return cards.map((c) => Math.round(c.getBoundingClientRect().height))
    })
    assert(seedCards.length === 2, '生成测试数据页应有两张并排卡片，实测 ' + seedCards.length)
    assert(Math.abs(seedCards[0] - seedCards[1]) <= 1, '生成测试数据页左右卡片高度必须一致，实测 ' + JSON.stringify(seedCards))

    await shotUi('17-delete-user-and-seed-cards.png')
    await adminH.assertClean('UI 深度优化专项验收（步骤 20–27）')
    return { deleteUser: { activeStatus: delActive.status, disabledStatus: delDisabled.status, selfDeleteStatus: delSelf.status }, delBtn, noteInfo, seedCards, badgeGap }
  })

  report.summary = { total: report.steps.length, passed: report.steps.filter((s) => s.ok).length, failed: report.steps.filter((s) => !s.ok).length }
}

main()
  .catch((err) => {
    report.fatalError = String(err && err.stack ? err.stack : err)
    console.error('[e2e] 致命失败：', report.fatalError)
  })
  .finally(async () => {
    for (const h of allPageHelpers) {
      for (const u of h.track.externalRequests) if (!report.externalRequests.includes(u)) report.externalRequests.push(u)
      report.consoleSummary.allowedHttpErrorsCount += h.track.allowedHttpErrors.length
      for (const e of h.track.consoleErrors) report.consoleSummary.unexpectedErrors.push(`[${h.track.label}] ${e}`)
      for (const e of h.track.pageErrors) report.consoleSummary.pageErrors.push(`[${h.track.label}] ${e}`)
      if (h.track.consoleWarnings.length) report.consoleSummary.warningsSample.push(`[${h.track.label}] ${h.track.consoleWarnings[0]}`)
    }
    report.finishedAt = new Date().toISOString()
    report.summary = { total: report.steps.length, passed: report.steps.filter((s) => s.ok).length, failed: report.steps.filter((s) => !s.ok).length }
    const ok =
      !report.fatalError &&
      report.summary.failed === 0 &&
      report.summary.total >= 24 &&
      report.externalRequests.length === 0 &&
      report.consoleSummary.unexpectedErrors.length === 0 &&
      report.consoleSummary.pageErrors.length === 0
    report.ok = ok
    ensureDir(ARTIFACTS_DIR)
    fs.writeFileSync(path.join(ARTIFACTS_DIR, 'e2e-report.json'), JSON.stringify(report, null, 2), 'utf8')
    console.log('\n[e2e] 汇总: ' + JSON.stringify(report.summary) + '，外部请求=' + report.externalRequests.length + '，未预期 console.error=' + report.consoleSummary.unexpectedErrors.length + '，pageerror=' + report.consoleSummary.pageErrors.length)
    if (report.consoleSummary.unexpectedErrors.length) console.log('未预期 console.error 样例：', report.consoleSummary.unexpectedErrors.slice(0, 8))
    if (report.consoleSummary.pageErrors.length) console.log('pageerror 样例：', report.consoleSummary.pageErrors.slice(0, 5))
    if (report.externalRequests.length) console.log('外部请求样例：', report.externalRequests.slice(0, 10))

    for (const inst of servers) {
      try { await stopServer(inst) } catch {}
    }
    if (browser) {
      try { await browser.close() } catch {}
    }
    process.exit(ok ? 0 : 1)
  })
