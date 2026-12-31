import fs from 'node:fs'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import {
  ARTIFACTS_DIR,
  BIN_DIR,
  ROOT,
  chrome84Path,
  ensureDir,
  exeName,
  freePort,
  goEnvVars,
  killTree,
  resolveGoBin,
  runSyncCapture,
  waitForHttp,
} from './lib.mjs'

const require = createRequire(import.meta.url)
export const puppeteer = require('puppeteer-core')

export function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

export async function launchChrome84(extraArgs = []) {
  const execPath = chrome84Path()
  const browser = await puppeteer.launch({
    executablePath: execPath,
    headless: true,
    defaultViewport: { width: 1500, height: 940 },
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-sync',
      '--no-pings',
      '--disable-domain-reliability',
      '--disable-features=Translate,MediaRouter',
      '--safebrowsing-disable-auto-update',
      ...extraArgs,
    ],
  })
  const version = await browser.version()
  if (!version.includes('84.')) {
    await browser.close()
    throw new Error('浏览器版本不是 Chrome 84（实际：' + version + '），拒绝继续验收')
  }
  return { browser, version, executablePath: execPath }
}

export async function startServer(opts = {}) {
  const tag = opts.name || 'inst'
  const dir = opts.dir || path.join(ARTIFACTS_DIR, 'e2e-runtime', tag + '-' + Date.now() + '-' + Math.floor(Math.random() * 10000))
  ensureDir(dir)
  const port = opts.port || (await freePort())
  const binPath = opts.binPath || path.join(BIN_DIR, exeName())
  const args = ['--host', '127.0.0.1', '--port', String(port)]
  if (opts.enableSeed) args.push('--enable-seed')
  if (opts.enableSeed === false) args.push('--enable-seed=false')
  if (opts.extraArgs) args.push(...opts.extraArgs)
  const env = { ...process.env, CGO_ENABLED: '0', DOCNUM_EXE_DIR: dir, ...(opts.env || {}) }
  const logFile = path.join(ARTIFACTS_DIR, 'e2e-' + tag + '-' + port + '.log')
  fs.writeFileSync(logFile, '', 'utf8')

  const child = spawn(binPath, args, {
    cwd: dir,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', (d) => {
    const s = d.toString('utf8')
    stdout += s
    fs.appendFileSync(logFile, s, 'utf8')
  })
  child.stderr.on('data', (d) => {
    const s = d.toString('utf8')
    stderr += s
    fs.appendFileSync(logFile, s, 'utf8')
  })

  const baseUrl = 'http://127.0.0.1:' + port
  await waitForHttp(baseUrl + '/api/v1/health', 30000)
  const setupMatch = stdout.match(/\[setup\]\s+(http:\/\/[^\s]+\/setup\?token=([A-Za-z0-9_-]+))/)
  return {
    tag,
    dir,
    port,
    baseUrl,
    origin: baseUrl,
    child,
    logFile,
    getStdout: () => stdout,
    getStderr: () => stderr,
    setupUrl: setupMatch ? setupMatch[1] : '',
    setupToken: setupMatch ? setupMatch[2] : '',
    configPath: path.join(dir, 'config.json'),
    dataDir: path.join(dir, 'Data'),
    exePath: binPath,
  }
}

export async function stopServer(inst, timeoutMs = 8000) {
  if (!inst || !inst.child) return
  const child = inst.child
  if (child.exitCode === null) {
    const done = new Promise((resolve) => {
      child.once('exit', () => resolve(true))
      setTimeout(() => resolve(false), timeoutMs)
    })
    killTree(child)
    await done
  }
}

export async function api(instOrUrl, token, method, apiPath, body, extraHeaders = {}) {
  const baseUrl = typeof instOrUrl === 'string' ? instOrUrl : instOrUrl.baseUrl
  const headers = { ...(extraHeaders || {}) }
  if (token) headers['Authorization'] = 'Bearer ' + token
  let payload
  if (body instanceof FormData) {
    payload = body
  } else if (body !== undefined && body !== null) {
    headers['Content-Type'] = 'application/json'
    payload = JSON.stringify(body)
  }
  const res = await fetch(baseUrl + '/api/v1' + apiPath, { method, headers, body: payload })
  const ct = res.headers.get('content-type') || ''
  if (ct.includes('application/json')) {
    const j = await res.json()
    return { status: res.status, body: j, data: j && j.data !== undefined ? j.data : j, message: (j && j.message) || '' }
  }
  const buf = Buffer.from(await res.arrayBuffer())
  return { status: res.status, buf, headers: res.headers, body: null, data: null, message: '' }
}

export async function uploadMultipart(instOrUrl, token, apiPath, filePath, fieldName = 'file', extraFields = {}) {
  const fd = new FormData()
  const bytes = fs.readFileSync(filePath)
  fd.append(fieldName, new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), path.basename(filePath))
  for (const [k, v] of Object.entries(extraFields)) fd.append(k, String(v))
  return api(instOrUrl, token, 'POST', apiPath, fd)
}

export async function loginApi(instOrUrl, username, password) {
  const r = await api(instOrUrl, '', 'POST', '/auth/login', { username, password })
  if (r.status !== 200 || !r.data || !r.data.token) {
    throw new Error('API 登录失败 ' + username + '：HTTP ' + r.status + ' ' + r.message)
  }
  return { token: r.data.token, user: r.data.user }
}

export const allPageHelpers = []

// Attach full console / pageerror / failed-request / cross-origin tracking and download directory.
export async function createTrackedPage(browser, inst, opts = {}) {
  const context = opts.context || null
  const page = context ? await context.newPage() : await browser.newPage()
  const dlDir = ensureDir(opts.downloadDir || path.join(inst.dir, 'downloads'))
  await page.setViewport({ width: 1500, height: 940 })
  try {
    const cdp = await page.target().createCDPSession()
    await cdp.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: dlDir })
  } catch (e) {
    // Browser.setDownloadBehavior fallback
  }

  const track = {
    label: opts.label || page.url(),
    consoleErrors: [],
    consoleWarnings: [],
    pageErrors: [],
    requestFailed: [],
    externalRequests: [],
    allowedHttpErrors: [],
    allowStatuses: opts.allowStatuses || [],
  }

  await page.setRequestInterception(true)
  page.on('request', (req) => {
    const u = req.url()
    if (
      u.startsWith(inst.origin + '/') ||
      u === inst.origin ||
      u.startsWith('data:') ||
      u.startsWith('blob:') ||
      u.startsWith('about:')
    ) {
      req.continue()
    } else {
      track.externalRequests.push(u)
      req.abort('blocked-by-client')
    }
  })
  page.on('console', (msg) => {
    const type = msg.type()
    const text = msg.text()
    if (type === 'error') {
      const m = text.match(/status of (\d{3})/)
      const st = m ? Number(m[1]) : 0
      if (st && track.allowStatuses.includes(st)) {
        track.allowedHttpErrors.push(text)
      } else {
        track.consoleErrors.push(text)
      }
    } else if (type === 'warning' || type === 'warn') {
      track.consoleWarnings.push(text)
    }
  })
  page.on('pageerror', (err) => {
    track.pageErrors.push(String(err && err.stack ? err.stack : err))
  })
  page.on('requestfailed', (req) => {
    const err = req.failure() ? req.failure().errorText : ''
    track.requestFailed.push({ url: req.url(), error: err })
  })

  const helpers = {
    page,
    context,
    track,
    dlDir,
    inst,
    allowStatus(codes) {
      for (const c of codes) if (!track.allowStatuses.includes(c)) track.allowStatuses.push(c)
    },
    async goto(p, waitMs = 450) {
      const url = p.startsWith('http') ? p : inst.baseUrl + p
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 })
      if (waitMs) await sleep(waitMs)
    },
    async waitSel(sel, timeout = 20000, visible = true) {
      await page.waitForSelector(sel, { timeout, visible })
      return page.$(sel)
    },
    async setInput(sel, value) {
      await page.waitForSelector(sel, { timeout: 20000 })
      await page.$eval(
        sel,
        (el, v) => {
          const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
          const setter = Object.getOwnPropertyDescriptor(proto, 'value').set
          setter.call(el, v)
          el.dispatchEvent(new Event('input', { bubbles: true }))
          el.dispatchEvent(new Event('change', { bubbles: true }))
        },
        String(value)
      )
    },
    async clickSel(sel, timeout = 20000) {
      await page.waitForSelector(sel, { timeout, visible: true })
      const el = await page.$(sel)
      await el.click()
    },
    // Click a button or link by its visible text (exact match preferred, then startsWith/includes).
    async clickText(text, scopeSel = '', exact = false) {
      const handle = await page.evaluateHandle(
        (txt, scope, isExact) => {
          const root = scope ? document.querySelector(scope) : document
          if (!root) return null
          const els = Array.from(root.querySelectorAll('button, a, [role="tab"]'))
          const norm = (s) => (s || '').replace(/\s+/g, ' ').trim()
          const matches = els.filter((e) => {
            if (e.disabled) return false
            const r = e.getBoundingClientRect()
            if (r.width === 0 && r.height === 0) return false
            const t = norm(e.innerText || e.textContent)
            return isExact ? t === txt : t === txt || t.indexOf(txt) !== -1
          })
          if (!matches.length) return null
          matches.sort((a, b) => {
            const ta = norm(a.innerText || a.textContent).length
            const tb = norm(b.innerText || b.textContent).length
            return ta - tb
          })
          return matches[0]
        },
        text,
        scopeSel,
        exact
      )
      const el = handle.asElement()
      if (!el) throw new Error('找不到可点击按钮/链接文本：' + text + (scopeSel ? '（在 ' + scopeSel + ' 内）' : ''))
      await el.click()
      await sleep(120)
    },
    async clickRowButton(rowSel, btnText) {
      const handle = await page.evaluateHandle(
        (rSel, bTxt) => {
          const row = document.querySelector(rSel)
          if (!row) return null
          const btns = Array.from(row.querySelectorAll('button'))
          return btns.find((b) => !b.disabled && (b.innerText || '').trim().indexOf(bTxt) !== -1) || null
        },
        rowSel,
        btnText
      )
      const el = handle.asElement()
      if (!el) throw new Error('在行 ' + rowSel + ' 内找不到按钮：' + btnText)
      await el.click()
      await sleep(150)
    },
    async clickConfirmSubmit() {
      await page.waitForSelector('[data-testid="confirm-submit"]', { visible: true, timeout: 15000 })
      await page.click('[data-testid="confirm-submit"]')
    },
    async selectOption(triggerSelector, optionText) {
      const expanded = await page.$eval(triggerSelector, (el) => el.getAttribute('aria-expanded'))
      if (expanded !== 'true') await page.click(triggerSelector)
      await page.waitForSelector('.select-menu [role="option"]', { visible: true, timeout: 10000 })
      const handle = await page.evaluateHandle(
        (txt) => {
          const opts = Array.from(document.querySelectorAll('.select-menu [role="option"]'))
          const norm = (s) => (s || '').replace(/\s+/g, ' ').trim()
          return (
            opts.find((o) => {
              const span = o.querySelector('span')
              const firstTxt = span && span.childNodes.length ? span.childNodes[0].textContent.trim() : ''
              return firstTxt === txt
            }) ||
            opts.find((o) => norm(o.textContent).startsWith(txt)) ||
            opts.find((o) => norm(o.textContent).indexOf(txt) !== -1) ||
            null
          )
        },
        optionText
      )
      const el = handle.asElement()
      if (!el) throw new Error('下拉中找不到选项：' + optionText)
      await el.click()
      await sleep(200)
    },
    async selectByLabel(labelText, optionText) {
      const ok = await page.evaluate((lt) => {
        const labels = Array.from(document.querySelectorAll('label.field-label, label'))
        const lab = labels.find((l) => (l.textContent || '').indexOf(lt) !== -1)
        if (!lab) return 'no-label'
        let trig = null
        if (lab.htmlFor) trig = document.getElementById(lab.htmlFor)
        if (!trig && lab.parentElement) trig = lab.parentElement.querySelector('button.select-trigger, select')
        if (!trig) return 'no-trigger'
        if (trig.getAttribute('aria-expanded') !== 'true') trig.click()
        return 'ok'
      }, labelText)
      if (ok !== 'ok') throw new Error('按标签打开下拉失败（' + labelText + '）：' + ok)
      await page.waitForSelector('.select-menu [role="option"]', { visible: true, timeout: 10000 })
      await helpers.selectOptionInOpenMenu(optionText)
    },
    async selectOptionInOpenMenu(optionText) {
      const handle = await page.evaluateHandle(
        (txt) => {
          const opts = Array.from(document.querySelectorAll('.select-menu [role="option"]'))
          return opts.find((o) => (o.textContent || '').indexOf(txt) !== -1) || null
        },
        optionText
      )
      const el = handle.asElement()
      if (!el) throw new Error('已展开下拉中找不到选项：' + optionText)
      await el.click()
      await sleep(200)
    },
    async clickLabelCheckbox(labelText) {
      const ok = await page.evaluate((lt) => {
        const labels = Array.from(document.querySelectorAll('label.ui-checkbox'))
        const lab = labels.find((l) => (l.textContent || '').indexOf(lt) !== -1)
        if (!lab) return false
        lab.click()
        return true
      }, labelText)
      if (!ok) throw new Error('找不到复选框标签：' + labelText)
      await sleep(100)
    },
    async bodyText() {
      return page.evaluate(() => (document.body ? document.body.innerText : ''))
    },
    async textOf(sel) {
      await page.waitForSelector(sel, { timeout: 20000 })
      return page.$eval(sel, (el) => (el.innerText || el.textContent || '').trim())
    },
    async waitText(text, timeout = 20000) {
      await page.waitForFunction(
        (t) => {
          const s = document.body ? document.body.innerText : ''
          return s.indexOf(t) !== -1
        },
        { timeout },
        text
      )
    },
    async token() {
      return page.evaluate(() => localStorage.getItem('docnum.token') || '')
    },
    async loginUI(username, password) {
      await helpers.goto('/login', 500)
      await helpers.setInput('[data-testid="login-username"]', username)
      await helpers.setInput('[data-testid="login-password"]', password)
      await helpers.clickSel('[data-testid="login-submit"]')
      await page.waitForFunction(() => location.pathname !== '/login', { timeout: 25000 })
      await sleep(500)
    },
    async assertNotErrorBoundary() {
      const hasEB = await page.$('[data-testid="error-boundary"]')
      const txt = await helpers.bodyText()
      if (hasEB || txt.indexOf('当前模块显示出现异常') !== -1) {
        throw new Error('页面触发 ErrorBoundary 崩溃白屏兜底：' + txt.slice(0, 300))
      }
      const len = txt.trim().length
      if (len < 10) throw new Error('页面疑似白屏（body innerText 长度=' + len + '）')
    },
    recentDownloads() {
      return fs.readdirSync(dlDir).filter((f) => f.endsWith('.xlsx')).map((f) => path.join(dlDir, f))
    },
    newXlsxDownloads(beforeSet) {
      return helpers.recentDownloads().filter((f) => !beforeSet.includes(path.basename(f)))
    },
    async assertClean(label = '') {
      const errs = []
      if (track.pageErrors.length) errs.push('pageErrors: ' + track.pageErrors.join(' | '))
      if (track.consoleErrors.length) errs.push('consoleErrors: ' + track.consoleErrors.slice(0, 5).join(' | '))
      if (track.externalRequests.length) errs.push('外部网络请求: ' + track.externalRequests.join(', '))
      if (errs.length) throw new Error((label || track.label) + ' 页面错误检查未通过：' + errs.join(' ; '))
    },
  }
  allPageHelpers.push(helpers)
  return helpers
}

// Run Go excelize fixture/verify tool.
export function buildTestdataTool() {
  const outDir = ensureDir(path.join(ARTIFACTS_DIR, 'testdata'))
  const toolExe = path.join(outDir, process.platform === 'win32' ? 'xlsx-tool.exe' : 'xlsx-tool')
  const r = runSyncCapture(resolveGoBin(), ['build', '-o', toolExe, './scripts/testdata'], {
    cwd: ROOT,
    env: { ...goEnvVars(), CGO_ENABLED: '0' },
    timeoutMs: 90000,
  })
  if (r.code !== 0) throw new Error('构建 xlsx 工具失败：' + r.stdout + '\n' + r.stderr)
  return toolExe
}

export function runTestdataTool(toolExe, args) {
  const r = runSyncCapture(toolExe, args, { cwd: ROOT, env: { ...process.env }, timeoutMs: 60000 })
  if (r.code !== 0) throw new Error('xlsx 工具执行失败 (' + args.join(' ') + ')：' + r.stdout + '\n' + r.stderr)
  return r.stdout.trim()
}

export function spawnCliInitAdmin(instOrDir, name, password, displayName = '系统管理员') {
  const dir = typeof instOrDir === 'string' ? instOrDir : instOrDir.dir
  const binPath = path.join(BIN_DIR, exeName())
  const res = spawnSync(binPath, ['init-admin', '--name', name, '--password', password, '--display-name', displayName], {
    cwd: dir,
    env: { ...process.env, DOCNUM_EXE_DIR: dir, CGO_ENABLED: '0' },
    encoding: 'utf8',
    timeout: 30000,
    windowsHide: true,
  })
  return { code: res.status == null ? -1 : res.status, stdout: res.stdout || '', stderr: res.stderr || '' }
}

export { spawn }
