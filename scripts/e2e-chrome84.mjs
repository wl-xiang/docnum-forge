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
    throw err
  }
}

async function main() {
  ensureFreshBinary()
  const toolExe = buildTestdataTool()
  const fixDir = path.join(ARTIFACTS_DIR, 'testdata')
  runTestdataTool(toolExe, ['-mode', 'gen', '-out', fixDir, '-ws', '办公室', '-existing', ADMIN, '-prefix', '湘公〔2024〕', '-suffix', '号'])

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
  await runStep('03 模板构建器真实鼠标拖拽重排为「湘公〔2024〕34号」、服务端预览与保存', async () => {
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
    await adminH.setInput('[data-block-input="0"]', '湘公〔')
    await adminH.clickSel('[data-testid="add-year-block"]')
    await adminH.setInput('[data-block-input="1"]', '2024')
    // Intentionally scrambled: index 2 = "号", index 3 = "〕", index 4 = number
    await adminH.clickSel('[data-testid="add-text-block"]')
    await adminH.setInput('[data-block-input="2"]', '号')
    await adminH.clickSel('[data-testid="add-text-block"]')
    await adminH.setInput('[data-block-input="3"]', '〕')
    await adminH.clickSel('[data-testid="add-number-block"]')

    const beforePreview = await adminH.textOf('[data-testid="builder-preview-text"]')
    assertEq(beforePreview, '湘公〔2024号〕34', '拖拽前乱序预览文本')

    // Real mouse drag block 2 ("号") below block 4 (number) -> arrayMove(2,4) -> [湘〔, 2024, 〕, num, 号] = 湘公〔2024〕34号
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
    if (afterPreview !== '湘公〔2024〕34号') {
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
    assertEq(afterPreview, '湘公〔2024〕34号', '拖拽后实时预览必须为 湘公〔2024〕34号')

    await adminH.setInput('[data-testid="template-name-input"]', '办公室发文')
    await adminH.page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="server-preview-result"]')
      return el && el.textContent.indexOf('湘公〔2024〕34号') !== -1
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
    assertEq(t.sample, '湘公〔2024〕34号', '保存后服务端模板样例')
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
    assertEq(display, '湘公〔2024〕1号', '首个文号应为 湘公〔2024〕1号')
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
    assertEq(re.display, '湘公〔2024〕1号', '回池最小号应优先于新游标被取回')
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
    assertEq(hlPreview, '湘公〔2027〕34号', '克隆改年份后预览应为 湘公〔2027〕34号')
    await adminH.clickSel('[data-testid="save-template-btn"]')
    await adminH.page.waitForFunction(() => !document.querySelector('[data-testid="save-template-btn"]'), { timeout: 15000 })
    await sleep(500)
    const tl = await api(instA, adminToken, 'GET', `/workspaces/${wsOfficeId}/templates?status=active`)
    const clone = (tl.data.items || []).find((x) => x.name === '办公室发文2027')
    assert(clone, '克隆并改名保存后的模板未找到')
    assertEq(clone.sample, '湘公〔2027〕34号', '克隆模板服务端样例年份')
    const orig = (tl.data.items || []).find((x) => x.id === tplId)
    assertEq(orig.sample, '湘公〔2024〕34号', '原模板不受克隆修改影响')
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
      blocks: [{ type: 'text', value: '湘公〔' }, { type: 'year', value: '2024' }, { type: 'text', value: '〕' }, { type: 'number' }, { type: 'text', value: '号' }],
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
    assert(!(await hB.page.$('a[href="/admin/seed"]')), 'enable_seed=false 时侧边栏绝不能出现测试数据菜单入口')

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
    return { initAdminCliFirstExit: init1.code, initAdminCliSecondExit: init2.code, seedStatusHttp: statusResp.status, seedGenerateHttp: genResp.status, sidebarMenuAbsent: true }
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
      report.summary.total >= 19 &&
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
