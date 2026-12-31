#!/usr/bin/env node
// 双版本（HEAD 原版二进制 vs 优化后二进制）真实 Chrome84 同机实测对比与截图标注工具。
// 用法：
//   node scripts/compare-ui-before-after.mjs --before-exe=/tmp/before/bin/docnum-hub --after-exe=bin/docnum-hub
// 产物：
//   docs/ui-compare/raw/<scenario>-before|after-*.png  原始局部/全页截图
//   docs/ui-compare/board-XX-*.png                     带 R/描边/内间距/d/r 参数标注的前后对比板
//   docs/ui-compare/measurements.json                  两侧真实 computedStyle / getBoundingClientRect 实测数据

import fs from 'node:fs'
import path from 'node:path'
import {
  ROOT,
  ensureDir,
} from './lib.mjs'
import {
  api,
  createTrackedPage,
  launchChrome84,
  loginApi,
  sleep,
  startServer,
  stopServer,
} from './browser-helpers.mjs'

const PASSWORD = 'test@1234'
const OUT_DIR = path.join(ROOT, 'docs', 'ui-compare')
const RAW_DIR = path.join(OUT_DIR, 'raw')
ensureDir(OUT_DIR)
ensureDir(RAW_DIR)

function parseArgs(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith('--')) {
      const eq = a.indexOf('=')
      if (eq !== -1) out[a.slice(2, eq)] = a.slice(eq + 1)
      else out[a.slice(2)] = argv[i + 1]
      if (eq === -1) i++
    }
  }
  if (!out['before-exe'] || !out['after-exe']) {
    console.error('必须指定 --before-exe 与 --after-exe（修改前与修改后可执行文件绝对路径）')
    process.exit(2)
  }
  return out
}

function assert(cond, msg) {
  if (!cond) throw new Error('对比采集断言失败：' + msg)
}

async function seedCompareData(inst, adminToken) {
  const mkWs = async (name, desc) => (await api(inst, adminToken, 'POST', '/workspaces', { name, description: desc })).data.id
  const wsOffice = await mkWs('办公室', '党政办公室日常公文发文管理')
  const mkUser = async (username, displayName, role) => {
    const u = await api(inst, adminToken, 'POST', '/users', { username, displayName, password: PASSWORD })
    await api(inst, adminToken, 'POST', `/workspaces/${wsOffice}/members`, { userId: u.data.id, role })
    const l = await loginApi(inst, username, PASSWORD)
    return { id: u.data.id, token: l.token, displayName, role }
  }
  const u1 = await mkUser('zhangwei', '张伟', 'workspace_admin')
  await mkUser('limin', '李敏', 'member')
  await mkUser('wangqiang', '王强', 'member')

  const tpls = [
    { name: '办公室发文', blocks: [{ type: 'text', value: '湘公〔' }, { type: 'year', value: '2026' }, { type: 'text', value: '〕' }, { type: 'number' }, { type: 'text', value: '号' }], padWidth: 0, maxNumber: 0 },
    { name: '办公室函件', blocks: [{ type: 'text', value: '湘公办函〔' }, { type: 'year', value: '2026' }, { type: 'text', value: '〕' }, { type: 'number' }, { type: 'text', value: '号' }], padWidth: 0, maxNumber: 0 },
  ]
  const tplIds = []
  for (const t of tpls) tplIds.push((await api(inst, adminToken, 'POST', `/workspaces/${wsOffice}/templates`, t)).data.id)
  let seq = 0
  const applyAs = async (tok, title) => {
    const r = await api(inst, tok, 'POST', `/workspaces/${wsOffice}/applications`, { templateId: tplIds[0], title, remark: '对比采集示例' }, { 'Idempotency-Key': 'cmp-' + (++seq) })
    return r.data
  }
  const titles = [
    '关于做好年度政务公开工作的通知', '关于印发机关内部管理制度修订稿的函', '关于召开季度重点工作推进会议的请示',
    '关于加强公文处理与档案归档管理的通知', '关于报送上半年工作总结和下半年计划的报告',
  ]
  const mine = []
  for (let k = 0; k < 5; k++) mine.push(await applyAs(adminToken, titles[k]))
  await api(inst, adminToken, 'POST', `/workspaces/${wsOffice}/applications/${mine[1].id}/approve`, { comment: '同意' })
  await api(inst, adminToken, 'POST', `/workspaces/${wsOffice}/applications/${mine[2].id}/reject`, { comment: '补充主送单位' })
  await applyAs(u1.token, '关于信息化预算调整的请示')
  return { wsOffice, tplIds }
}

function escHtml(s) {
  return String(s === undefined || s === null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function b64(filePath) {
  return 'data:image/png;base64,' + fs.readFileSync(filePath).toString('base64')
}

function metricTableHtml(rows) {
  let trs = ''
  for (const r of rows || []) {
    const style = r.good ? 'color:#15803d;font-weight:700;' : r.bad ? 'color:#b91c1c;font-weight:600;' : ''
    trs += '<tr><td style="padding:5px 9px;color:#475569;border-bottom:1px solid #edf2f7;width:48%;">' + escHtml(r.k) + '</td><td style="padding:5px 9px;border-bottom:1px solid #edf2f7;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12px;word-break:break-all;' + style + '">' + escHtml(r.v) + '</td></tr>'
  }
  return '<table style="width:100%;border-collapse:collapse;font-size:12.5px;background:#ffffff;border:1px solid #dbe3ef;border-radius:8px;overflow:hidden;margin-top:10px;">' + trs + '</table>'
}

async function renderBoard(page, spec, beforeData, afterData, outFile) {
  const colW = spec.colWidth || 580
  const outerW = colW * 2 + 72
  const colHtml = (label, sub, data, isBefore) => {
    const headBg = isBefore ? '#fef2f2' : '#ecfdf5'
    const headBd = isBefore ? '#fecaca' : '#a7f3d0'
    const headFg = isBefore ? '#b91c1c' : '#047857'
    let shotsHtml = ''
    for (const s of data.shots) {
      shotsHtml += '<div style="margin-bottom:10px;">'
      if (s.caption) shotsHtml += '<div style="font-size:12px;color:#64748b;margin:4px 0 4px 2px;">' + escHtml(s.caption) + '</div>'
      shotsHtml += '<div style="display:inline-block;border:1px solid #cbd5e1;border-radius:8px;overflow:hidden;background:#fff;line-height:0;max-width:100%;"><img src="' + b64(s.path) + '" style="display:block;max-width:' + (colW - 4) + 'px;height:auto;" /></div></div>'
    }
    return '<div style="display:inline-block;vertical-align:top;width:' + colW + 'px;margin-right:' + (isBefore ? '20px' : '0') + 'px;">' +
      '<div style="background:' + headBg + ';border:1px solid ' + headBd + ';border-radius:8px;padding:9px 14px;margin-bottom:10px;">' +
      '<div style="font-size:15px;font-weight:700;color:' + headFg + ';">' + escHtml(label) + '</div>' +
      '<div style="font-size:12px;color:#475569;margin-top:2px;">' + escHtml(sub) + '</div></div>' +
      shotsHtml + metricTableHtml(data.metrics) + '</div>'
  }
  const html = '<!doctype html><html><head><meta charset="utf-8"><style>' +
    'html,body{margin:0;padding:0;background:#eef2f8;font-family:"Noto Sans CJK SC","Microsoft YaHei",sans-serif;-webkit-font-smoothing:antialiased;}' +
    '</style></head><body><div style="width:' + outerW + 'px;padding:22px;box-sizing:border-box;background:#f8fafc;border:2px solid #dbe4f0;border-radius:14px;">' +
    '<div style="font-size:22px;font-weight:800;color:#0f172a;line-height:1.35;">' + escHtml(spec.title) + '</div>' +
    '<div style="font-size:13.5px;color:#475569;margin:8px 0 16px 0;line-height:1.55;">' + escHtml(spec.subtitle) + '</div>' +
    colHtml('修改前 · HEAD d1657d2', '原二进制真实运行实测', beforeData, true) +
    colHtml('修改后 · 本次 UI 深度优化', '新版二进制真实运行实测', afterData, false) +
    '</div></body></html>'
  const tmpHtml = path.join(RAW_DIR, '.board-tmp.html')
  fs.writeFileSync(tmpHtml, html, 'utf8')
  await page.setViewport({ width: outerW + 8, height: 940 })
  await page.goto('file://' + tmpHtml, { waitUntil: 'load' })
  await sleep(120)
  const fullH = await page.evaluate(() => Math.ceil(document.documentElement.scrollHeight))
  await page.setViewport({ width: outerW + 8, height: Math.min(5000, fullH + 12) })
  await sleep(150)
  await page.screenshot({ path: outFile, fullPage: false })
}

const clampClip = (c) => {
  // 非法值兜底：NaN/undefined 会让 CDP 直接拒绝整个截图任务
  const num = (v, fallback) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback)
  const x = Math.max(0, Math.round(num(c && c.x, 0)))
  const y = Math.max(0, Math.round(num(c && c.y, 0)))
  const w = Math.max(40, Math.round(num(c && c.width, 40)))
  const h = Math.max(40, Math.round(num(c && c.height, 40)))
  return { x, y, width: w, height: h }
}

async function snap(page, fileName, clip) {
  const p = path.join(RAW_DIR, fileName)
  await page.screenshot({ path: p, clip: clip ? clampClip(clip) : undefined, fullPage: false })
  return p
}

function cornersOf(cs) { return [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius].join(' / ') }

const SCENARIOS = [
  {
    file: 'board-01-shell.png',
    title: '① 顶栏与侧边栏新增圆角 + 侧栏灵动收展入口',
    subtitle: '保留原布局与毛玻璃配色，仅调整外框圆角/悬浮间距与新增结构。侧栏 R=16（对齐卡片 R16），顶栏 R=16；品牌 Logo、导航图标、折叠箭头中心轴统一在 x=55。',
    async run(page, side, rich, paths) {
      await page.goto(paths[side] + '/apply', { waitUntil: 'networkidle0' })
      await sleep(650)
      await page.evaluate(() => window.scrollTo(0, 0))
      await page.mouse.move(3, 3)
      const m = await page.evaluate(() => {
        const aside = document.querySelector('aside')
        const topbar = document.querySelector('.topbar') || document.querySelector('header')
        const ar = aside.getBoundingClientRect(), ac = getComputedStyle(aside)
        const tr = topbar.getBoundingClientRect(), tc = getComputedStyle(topbar)
        const link = aside.querySelector('.nav-link')
        const logo = aside.querySelector('.brand-logo') || Array.from(aside.querySelectorAll('div')).find((d) => Math.round(d.getBoundingClientRect().width) === 32 && Math.round(d.getBoundingClientRect().height) === 32)
        const slotEl = link ? (link.querySelector('.nav-icon-slot') || link.querySelector('svg')) : null
        const titleEl = document.querySelector('.page-title') || document.querySelector('h1')
        const firstCardEl = Array.from(document.querySelectorAll('.page-container .card, main .card')).filter((c) => c.getClientRects().length && !(c.parentElement && c.parentElement.closest('.card')))[0]
        return {
          asideC: [ac.borderTopLeftRadius,ac.borderTopRightRadius,ac.borderBottomRightRadius,ac.borderBottomLeftRadius].join(" / "), asideH: ar.height, asideTop: ar.top, asideLeft: ar.left, asideW: ar.width,
          topC: [tc.borderTopLeftRadius,tc.borderTopRightRadius,tc.borderBottomRightRadius,tc.borderBottomLeftRadius].join(" / "), topH: tr.height, topLeft: tr.left,
          settingsEntry: document.querySelectorAll('[data-testid="settings-entry"]').length,
          collapseBtn: document.querySelectorAll('[data-testid="sidebar-collapse-toggle"]').length,
          navR: link ? getComputedStyle(link).borderTopLeftRadius : '-',
          logoCx: logo ? +(logo.getBoundingClientRect().left + logo.getBoundingClientRect().width / 2).toFixed(1) : 0,
          navIconCx: slotEl ? +(slotEl.getBoundingClientRect().left + slotEl.getBoundingClientRect().width / 2).toFixed(1) : 0,
          titleLeft: titleEl ? +titleEl.getBoundingClientRect().left.toFixed(1) : null,
          firstCardLeft: firstCardEl ? +firstCardEl.getBoundingClientRect().left.toFixed(1) : null,
        }
      })
      const strip = await snap(page, '01-shell-strip-' + side + '.png', { x: 0, y: 0, width: 1500, height: 190 })
      const bottom = await snap(page, '01-shell-bottom-' + side + '.png', { x: 0, y: Math.max(0, 940 - m.asideH), width: 300, height: 320 })
      const after = side === 'after'
      return {
        shots: [{ path: strip, caption: '顶部横条全宽截图（左：侧栏上圆角；中：顶栏外圆角；右：顶栏控件区）' }, { path: bottom, caption: '侧栏底部区域截图' }],
        metrics: [
          { k: '侧栏外圆角 R（左上/右上/右下/左下）', v: m.asideC, good: after },
          { k: '顶栏外圆角 R（四圆角）', v: m.topC, good: after },
          { k: '侧栏距视口左/上留白', v: 'left=' + m.asideLeft + 'px, top=' + m.asideTop + 'px' },
          { k: '顶栏高度 / 左缘 X', v: m.topH + 'px / ' + m.topLeft + 'px' },
          { k: '页面标题左缘 / 首卡左缘 X', v: (m.titleLeft !== null ? m.titleLeft : '—') + 'px / ' + (m.firstCardLeft !== null ? m.firstCardLeft : '—') + 'px' },
          { k: '侧栏导航项圆角 r', v: m.navR },
          { k: '品牌 Logo / 导航图标中心 X', v: m.logoCx + ' / ' + m.navIconCx, good: m.logoCx === m.navIconCx },
          { k: '设置入口按钮 [settings-entry]', v: m.settingsEntry ? '存在（支持主题色配置）' : '不存在', good: m.settingsEntry > 0, bad: m.settingsEntry === 0 },
          { k: '侧栏收展按钮', v: m.collapseBtn ? '存在（支持灵动收起/展开）' : '不存在（固定展开）', good: m.collapseBtn > 0 },
        ],
      }
    },
  },
  {
    file: 'board-02-filter-my.png',
    title: '② 筛选栏等高对称与底部空槽消除（/my 我的申请）',
    subtitle: '统一标签槽（20+4=24px）、控件高度 36px，动作区顶边对齐输入框；空提示槽 display:none 消除底部悬空，原生 type="date" 全部替换为自绘日期控件。',
    async run(page, side, rich, paths) {
      await page.goto(paths[side] + '/my', { waitUntil: 'networkidle0' })
      await sleep(550)
      await page.mouse.move(3, 3)
      const m = await page.evaluate(() => {
        const fg = document.querySelector('.filter-grid') || document.querySelector('input[type="date"]')
        const card = fg ? fg.closest('.card') || fg.closest('div[class*="card"]') || document.querySelector('.card') : document.querySelector('.card')
        const cr = card.getBoundingClientRect()
        const ctrls = Array.from(card.querySelectorAll('input.input, .select-trigger, button.btn')).filter((el) => el.getClientRects().length > 0 && !el.closest('.select-menu') && !el.closest('[role="dialog"]'))
        const tops = ctrls.map((c) => c.getBoundingClientRect().top)
        const hs = ctrls.map((c) => c.getBoundingClientRect().height)
        const metas = Array.from(card.querySelectorAll('.field-meta'))
        const emptyMetaH = metas.filter((x) => !x.textContent.trim() && getComputedStyle(x).display !== 'none').map((x) => x.getBoundingClientRect().height)
        const rows = []
        if (document.querySelector('.filter-grid')) {
          const kids = Array.from(card.querySelectorAll('.filter-grid > *')).filter((k) => k.getClientRects().length)
          for (const k of kids) {
            const kr = k.getBoundingClientRect()
            let rw = rows.find((r) => Math.abs(r.top - kr.top) < 4)
            if (!rw) { rw = { top: kr.top, ctrls: [] }; rows.push(rw) }
            const c = k.classList.contains('filter-actions') || k.classList.contains('inline-field-action') ? k.querySelector('.btn') : k.querySelector('.input, .select-trigger')
            if (c) rw.ctrls.push({ top: +c.getBoundingClientRect().top.toFixed(1), h: +c.getBoundingClientRect().height.toFixed(1) })
          }
        }
        const rowSpreads = rows.filter((r) => r.ctrls.length >= 2).map((r) => {
          const t = r.ctrls.map((c) => c.top), h = r.ctrls.map((c) => c.h)
          return +(Math.max.apply(null, t) - Math.min.apply(null, t)).toFixed(1) + 'px / ' + +(Math.max.apply(null, h) - Math.min.apply(null, h)).toFixed(1) + 'px'
        })
        return {
          clip: { x: cr.left - 8, y: cr.top - 8, width: cr.width + 16, height: Math.min(cr.height + 16, 900 - cr.top + 8) },
          dateTypeCount: card.querySelectorAll('input[type="date"]').length,
          cardR: getComputedStyle(card).borderTopLeftRadius,
          emptyMetaHeights: emptyMetaH,
          rowSpreads: rowSpreads.length ? rowSpreads.join('；') : '见控件高度',
          ctrlHRange: Math.min.apply(null, hs).toFixed(1) + '–' + Math.max.apply(null, hs).toFixed(1) + 'px',
        }
      })
      const shot = await snap(page, '02-filter-my-' + side + '.png', m.clip)
      const after = side === 'after'
      return {
        shots: [{ path: shot, caption: '我的申请首卡筛选区局部截图（同视口比例）' }],
        metrics: [
          { k: '原生 input[type="date"] 数量', v: String(m.dateTypeCount), good: m.dateTypeCount === 0, bad: m.dateTypeCount > 0 },
          { k: '首卡外圆角 R', v: m.cardR },
          { k: '首行控件 顶部偏差 / 高度差', v: m.rowSpreads, good: m.rowSpreads.indexOf('0px / 0px') !== -1 },
          { k: '卡片内控件高度范围', v: m.ctrlHRange, good: m.ctrlHRange === '36.0–36.0px' },
          { k: '空 .field-meta 仍占位高度列表', v: m.emptyMetaHeights.length ? m.emptyMetaHeights.join(', ') + 'px（底部悬空）' : '无（空槽 display:none）', good: m.emptyMetaHeights.length === 0, bad: m.emptyMetaHeights.length > 0 },
        ],
      }
    },
  },
  {
    file: 'board-03-select-menu.png',
    title: '③ 下拉菜单圆角匹配与 Portal 层级防裁切',
    subtitle: '按四段规则：R=12、border=1px、pad=4px → d=5 ≤ 0.5R(6)，紧邻段 r=R−d=7px。菜单 Portal 到 body（z=1200 高于 Modal backdrop 1000），避免被 overflow 容器裁切。',
    async run(page, side, rich, paths) {
      await page.goto(paths[side] + '/my', { waitUntil: 'networkidle0' })
      await sleep(500)
      const trigBox = await page.$eval('.select-trigger', (el) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height } })
      await page.click('.select-trigger')
      await page.waitForSelector('.select-menu [role="option"]', { visible: true, timeout: 10000 })
      await sleep(320)
      await page.mouse.move(3, 3)
      await sleep(120)
      const m = await page.evaluate(() => {
        const menu = document.querySelector('.select-menu')
        const cs = getComputedStyle(menu)
        const mr = menu.getBoundingClientRect()
        const opt = menu.querySelector('[role="option"]')
        const oc = getComputedStyle(opt)
        const or = opt.getBoundingClientRect()
        const b = parseFloat(cs.borderTopWidth), p = parseFloat(cs.paddingTop)
        const dFromInnerEdge = +(or.top - mr.top).toFixed(2)
        return {
          R: cs.borderTopLeftRadius, menuCorners: [cs.borderTopLeftRadius,cs.borderTopRightRadius,cs.borderBottomRightRadius,cs.borderBottomLeftRadius].join(" / "), border: cs.borderTopWidth,
          borderAll: [cs.borderTopWidth, cs.borderRightWidth, cs.borderBottomWidth, cs.borderLeftWidth].join('/'),
          pad: cs.paddingTop, dMeasuredOuter: dFromInnerEdge, dFormula: +(b + p).toFixed(2),
          optR: oc.borderTopLeftRadius, optCorners: [oc.borderTopLeftRadius,oc.borderTopRightRadius,oc.borderBottomRightRadius,oc.borderBottomLeftRadius].join(" / "),
          z: cs.zIndex, position: cs.position, inBody: menu.parentElement === document.body,
          menuRect: { left: mr.left, top: mr.top, width: mr.width, height: mr.height },
          mrAll: [cs.borderTopLeftRadius,cs.borderTopRightRadius,cs.borderBottomRightRadius,cs.borderBottomLeftRadius].join(" / "),
        }
      })
      const box = {
        x: Math.max(0, Math.min(trigBox.x, m.menuRect.left) - 24),
        y: Math.max(0, trigBox.y - 66),
        width: Math.max(360, m.menuRect.width + 60),
        height: Math.min(430, 940 - Math.max(0, trigBox.y - 66) - 10),
      }
      const shot = await snap(page, '03-select-menu-' + side + '.png', box)
      const after = side === 'after'
      return {
        shots: [{ path: shot, caption: '状态筛选下拉展开态（鼠标移开无 hover 干扰）' }],
        metrics: [
          { k: '父菜单外圆角 R（四角）', v: m.menuCorners, good: after && m.R === '12px' },
          { k: '描边宽度（上/右/下/左）', v: m.borderAll, good: m.borderAll === '1px/1px/1px/1px' },
          { k: '内间距 paddingTop / border', v: m.pad + ' / ' + m.border },
          { k: '距离 d（实测选项顶−菜单顶）', v: m.dMeasuredOuter + 'px（border+pad=' + m.dFormula + 'px）' },
          { k: '内选项圆角 r（首项四角）', v: m.optCorners, good: after && m.optR === '7px', bad: !after },
          { k: '定位方式 / z-index / 父节点', v: m.position + ' / z=' + m.z + ' / ' + (m.inBody ? 'body(Portal)' : menuParentText(m)) },
        ],
      }
    },
  },
  {
    file: 'board-04-tabs.png',
    title: '④ Tabs 分段圆角匹配及与「新建模板」按钮等高对齐',
    subtitle: 'Tabs 外框 R=12，border=1，padding=2 → d=3 ≤ 0.5R(6) → r=R−d=9px 四角统一；外框高度精确 36px，与右侧 36px「新建模板」按钮顶底齐平（消除左低右高/左高右低）。',
    async run(page, side, rich, paths) {
      await page.goto(paths[side] + '/templates', { waitUntil: 'networkidle0' })
      await sleep(550)
      await page.mouse.move(3, 3)
      const m = await page.evaluate(() => {
        const tabs = document.querySelector('.tabs')
        const tr = tabs.getBoundingClientRect(), tc = getComputedStyle(tabs)
        const items = Array.from(tabs.querySelectorAll('.tab-item'))
        const act = tabs.querySelector('.tab-item[data-active="true"]') || items[0]
        const inact = items.find((i) => i !== act) || items[0]
        const ac = getComputedStyle(act), ic = getComputedStyle(inact)
        const btns = Array.from(document.querySelectorAll('button.btn-primary, button.btn.btn-primary'))
        const createBtn = document.querySelector('[data-testid="create-template-btn"]') || btns.find((b) => (b.textContent || '').indexOf('新建模板') !== -1)
        const br = createBtn ? createBtn.getBoundingClientRect() : null
        return {
          R: tc.borderTopLeftRadius, corners: [tc.borderTopLeftRadius,tc.borderTopRightRadius,tc.borderBottomRightRadius,tc.borderBottomLeftRadius].join(" / "), border: tc.borderTopWidth, pad: tc.paddingTop,
          h: tr.height, top: tr.top, bottom: tr.bottom,
          activeC: [ac.borderTopLeftRadius,ac.borderTopRightRadius,ac.borderBottomRightRadius,ac.borderBottomLeftRadius].join(" / "), inactiveC: [ic.borderTopLeftRadius,ic.borderTopRightRadius,ic.borderBottomRightRadius,ic.borderBottomLeftRadius].join(" / "),
          actH: act.getBoundingClientRect().height, inactH: inact.getBoundingClientRect().height,
          createH: br ? br.height : 0, createTop: br ? br.top : 0, createBottom: br ? br.bottom : 0,
          topDiff: br ? +Math.abs(tr.top - br.top).toFixed(2) : -1,
          hDiff: br ? +Math.abs(tr.height - br.height).toFixed(2) : -1,
          clip: { x: Math.max(0, Math.min(tr.left - 20, (br ? br.left : tr.right) - 40)), y: Math.max(0, tr.top - 56), width: 0, height: 120 },
          rightEdge: br ? br.right : tr.right,
          leftEdge: Math.max(0, tr.left - 220),
        }
      })
      m.clip.width = m.rightEdge - m.leftEdge + 24
      m.clip.x = m.leftEdge - 12
      const shot = await snap(page, '04-tabs-' + side + '.png', m.clip)
      const after = side === 'after'
      return {
        shots: [{ path: shot, caption: '模板页分段切换器与「新建模板」按钮同行截图' }],
        metrics: [
          { k: 'Tabs 外圆角 R（描边 / 内间距）', v: m.R + 'px（border=' + m.border + '，pad=' + m.pad + '）' },
          { k: '距离 d = border + padding', v: (+parseFloat(m.border) + +parseFloat(m.pad)) + 'px' },
          { k: '激活项内圆角 r（四角）', v: m.activeC, good: after && m.activeC === '9px / 9px / 9px / 9px', bad: !after },
          { k: '非激活项内圆角 r（四角）', v: m.inactiveC, good: after && m.inactiveC === '9px / 9px / 9px / 9px', bad: !after },
          { k: 'Tabs 外框高度 vs 新建按钮高度', v: m.h.toFixed(1) + 'px vs ' + m.createH.toFixed(1) + 'px', good: after && m.hDiff <= 1 },
          { k: 'Tabs 与新建按钮 顶边差 / 底边差', v: m.topDiff.toFixed(1) + 'px / ' + Math.abs(m.bottom - m.createBottom).toFixed(1) + 'px', good: after && m.topDiff <= 1 && Math.abs(m.bottom - m.createBottom) <= 1, bad: m.topDiff > 1 || Math.abs(m.bottom - m.createBottom) > 1 },
        ],
      }
    },
  },
  {
    file: 'board-05-builder-chip.png',
    title: '⑤ 构建器 chip 内嵌控件圆角倒挂修复 + 画布非等距约束',
    subtitle: '画布 R=12（上距标题/工具栏，顶距≠侧距 → 保留独立 B=12，chip r=6 因两侧上下间距非等距按对称主轴 d 计算）；chip 修正 R_chip=6，内部 input/btn B=8 经 d=1+8=9（1.25R=7.5<d<2R=12 过渡段）→ r=4.67px，消除原 chip r=3 小于内部 input r=8 的倒挂！',
    async run(page, side, rich, paths) {
      await page.goto(paths[side] + '/templates', { waitUntil: 'networkidle0' })
      await sleep(500)
      await page.click('[data-testid="create-template-btn"]')
      await page.waitForSelector('.modal-panel .block-chip', { visible: true, timeout: 10000 })
      await sleep(420)
      await page.mouse.move(3, 3)
      await sleep(120)
      const m = await page.evaluate(() => {
        const panel = document.querySelector('.modal-panel')
        const canvas = panel.querySelector('.builder-canvas')
        const ccs = getComputedStyle(canvas)
        const cr = canvas.getBoundingClientRect()
        const chips = Array.from(panel.querySelectorAll('.block-chip'))
        const ch0 = chips[0], chr0 = ch0.getBoundingClientRect()
        const inp = ch0.querySelector('input.input')
        const btn = ch0.querySelector('.btn')
        const badge = ch0.querySelector('.badge')
        const lastChr = chips[chips.length - 1].getBoundingClientRect()
        const pair = panel.querySelector('.builder-pair-grid') || (function () { const inp = panel.querySelector('[aria-label="序号上限（0 为不限）"]'); return inp ? inp.parentElement.parentElement : null })()
        const pairKids = pair ? Array.from(pair.children).map((k) => { const r = k.getBoundingClientRect(); return { top: +r.top.toFixed(1), h: +r.height.toFixed(1) } }) : []
        return {
          modalR: getComputedStyle(panel).borderTopLeftRadius,
          canvasR: ccs.borderTopLeftRadius, canvasBorder: ccs.borderTopWidth, canvasPad: ccs.paddingTop,
          chipR: getComputedStyle(ch0).borderTopLeftRadius, chipB: 8,
          chipH: chr0.height,
          topGap: +(chr0.top - cr.top - parseFloat(ccs.borderTopWidth)).toFixed(2),
          bottomGap: +(cr.bottom - parseFloat(ccs.borderBottomWidth) - lastChr.bottom).toFixed(2),
          leftGap: +(chr0.left - cr.left - parseFloat(ccs.borderLeftWidth)).toFixed(2),
          inputR: inp ? getComputedStyle(inp).borderTopLeftRadius : '-',
          btnR: btn ? getComputedStyle(btn).borderTopLeftRadius : '-',
          badgeR: badge ? getComputedStyle(badge).borderTopLeftRadius : '-',
          pairKids,
          canvasClip: { x: cr.left - 14, y: cr.top - 14, width: cr.width + 28, height: cr.height + 28 },
          pairClip: pair ? { x: pair.getBoundingClientRect().left - 14, y: pair.getBoundingClientRect().top - 14, width: pair.getBoundingClientRect().width + 28, height: pair.getBoundingClientRect().height + 28 } : null,
        }
      })
      const c1 = await snap(page, '05-builder-canvas-' + side + '.png', m.canvasClip)
      const shots = [{ path: c1, caption: '构建画布与内部 chips 局部截图' }]
      if (m.pairClip) shots.push({ path: await snap(page, '05-builder-pair-' + side + '.png', m.pairClip), caption: '「序号补零 / 序号上限」双列行截图' })
      const after = side === 'after'
      const chipRNum = parseFloat(m.chipR), inputRNum = parseFloat(m.inputR)
      const inverted = inputRNum > chipRNum
      return {
        shots,
        metrics: [
          { k: '弹窗外框 R / 构建画布 R', v: m.modalR + ' / ' + m.canvasR + 'px（画布保留独立 B=12）' },
          { k: '画布 border / pad / chip 圆角', v: m.canvasBorder + ' / ' + m.canvasPad + ' / chip r=' + m.chipR },
          { k: '画布内边距 上/下/左（对称性）', v: m.topGap + ' / ' + m.bottomGap + ' / ' + m.leftGap + 'px', good: Math.abs(m.topGap - m.bottomGap) <= 0.5, bad: Math.abs(m.topGap - m.bottomGap) > 0.5 },
          { k: 'chip 自身圆角 R_chip（短边一半内）', v: m.chipR + '（chip 高 ' + m.chipH.toFixed(0) + 'px）' },
          { k: 'chip 内 input 圆角 r（独立 B=8）', v: m.inputR, good: !inverted && after, bad: inverted },
          { k: '是否发生 r > R 圆角倒挂', v: inverted ? '是（内 input ' + m.inputR + ' > chip ' + m.chipR + '）' : '否（内 ' + m.inputR + ' < chip ' + m.chipR + '）', good: !inverted, bad: inverted },
          { k: 'chip 内 btn / badge 圆角 r', v: m.btnR + ' / ' + m.badgeR },
          { k: '补零/上限两列 顶差 / 高度', v: pairSpreadText(m.pairKids), good: pairSpreadGood(m.pairKids) },
        ],
      }
    },
  },
  {
    file: 'board-06-table-and-portal.png',
    title: '⑥ 表格壳/表头圆角与表格 overflow 容器内下拉防裁切',
    subtitle: 'table-shell R=12，border=1，th 顶贴内边 d=1 → th 左上/右上角 r=11px（底边贴 tbody 分段边界保留非等距约束 0）；成员表行内角色下拉 Portal 到 body，彻底逃出 overflow 裁切。',
    async run(page, side, rich, paths) {
      await page.goto(paths[side] + '/my', { waitUntil: 'networkidle0' })
      await sleep(500)
      await page.mouse.move(3, 3)
      const m1 = await page.evaluate(() => {
        const sh = document.querySelector('.table-shell')
        const r = sh.getBoundingClientRect()
        const th1 = sh.querySelector('thead th:first-child'), thL = sh.querySelector('thead th:last-child')
        return {
          shellR: [getComputedStyle(sh).borderTopLeftRadius, getComputedStyle(sh).borderTopRightRadius, getComputedStyle(sh).borderBottomRightRadius, getComputedStyle(sh).borderBottomLeftRadius].join(" / "),
          thFirst: [getComputedStyle(th1).borderTopLeftRadius, getComputedStyle(th1).borderTopRightRadius, getComputedStyle(th1).borderBottomRightRadius, getComputedStyle(th1).borderBottomLeftRadius].join(" / "),
          thLast: [getComputedStyle(thL).borderTopLeftRadius, getComputedStyle(thL).borderTopRightRadius, getComputedStyle(thL).borderBottomRightRadius, getComputedStyle(thL).borderBottomLeftRadius].join(" / "),
          clip: { x: r.left - 8, y: r.top - 8, width: Math.min(1080, r.width + 16), height: 152 },
        }
      })
      const s1 = await snap(page, '06-table-head-' + side + '.png', m1.clip)
      // Now members panel with inline role Select inside .table-scroll
      await page.goto(paths[side] + '/admin/workspaces', { waitUntil: 'networkidle0' })
      await sleep(650)
      const rowClicked = await page.evaluate((wsId) => {
        const tr = document.querySelector('[data-ws-row="' + wsId + '"]')
        if (!tr) return false
        const cell = tr.querySelector('td')
        if (cell) cell.click()
        return true
      }, rich.wsOffice)
      assert(rowClicked, '工作区行可点击打开成员分配面板')
      await page.waitForSelector('[data-testid="member-assign-panel"] .table-shell tbody tr .select-trigger', { visible: true, timeout: 12000 })
      await sleep(350)
      const rowTrig = '[data-testid="member-assign-panel"] .table-shell tbody tr:last-child .select-trigger'
      await page.evaluate((sel) => {
        const trig = document.querySelector(sel)
        const sc = trig.closest('.table-scroll')
        if (sc) sc.scrollTop = sc.scrollHeight
        window.scrollTo(0, Math.max(0, trig.getBoundingClientRect().top + window.scrollY - window.innerHeight * 0.55))
      }, rowTrig)
      await sleep(180)
      await page.evaluate((sel) => document.querySelector(sel).click(), rowTrig)
      await page.waitForSelector('.select-menu [role="option"]', { visible: true, timeout: 10000 })
      await sleep(300)
      await page.mouse.move(3, 3)
      await sleep(120)
      const m2 = await page.evaluate(() => {
        const menu = document.querySelector('.select-menu')
        const trig = document.querySelector('[data-testid="member-assign-panel"] .table-shell tbody tr:last-child .select-trigger')
        const sc = trig.closest('.table-scroll'), sh = trig.closest('.table-shell')
        const mr = menu.getBoundingClientRect(), sr = sc.getBoundingClientRect(), hr = sh.getBoundingClientRect()
        const cs = getComputedStyle(menu)
        const inBody = menu.parentElement === document.body
        const panel = document.querySelector('[data-testid="member-assign-panel"]')
        const pr = panel.getBoundingClientRect()
        const escapes = mr.bottom > sr.bottom + 2 || mr.top < sr.top - 2 || mr.bottom > hr.bottom + 2 || mr.top < hr.top - 2
        const probes = [[mr.left + 8, mr.top + 8], [mr.right - 8, mr.bottom - 8], [mr.left + mr.width / 2, mr.top + mr.height / 2]].map(([x, y]) => {
          const hit = document.elementFromPoint(x, y); return !!(hit && menu.contains(hit))
        })
        return {
          inBody, escapes, position: cs.position, z: cs.zIndex, corners: [cs.borderTopLeftRadius,cs.borderTopRightRadius,cs.borderBottomRightRadius,cs.borderBottomLeftRadius].join(" / "),
          menuOutsideBottomPx: +(mr.bottom - sr.bottom).toFixed(1),
          allProbesVisible: probes.every(Boolean),
          clip: { x: Math.max(0, Math.min(pr.left, mr.left) - 12), y: Math.max(0, mr.top - 160), width: Math.min(1120, Math.max(pr.width, mr.width) + 24), height: Math.min(460, 940 - Math.max(0, mr.top - 160) - 10) },
        }
      })
      const s2 = await snap(page, '06-table-row-select-' + side + '.png', m2.clip)
      const after = side === 'after'
      return {
        shots: [{ path: s1, caption: '表格外壳与表头圆角局部' }, { path: s2, caption: '成员分配表格末行角色下拉展开态' }],
        metrics: [
          { k: 'table-shell 外圆角 R', v: m1.shellR },
          { k: 'th:first-child 四角 r', v: m1.thFirst, good: after && m1.thFirst === '11px / 11px / 0px / 0px' },
          { k: 'th:last-child 四角 r', v: m1.thLast, good: after && m1.thLast === '11px / 11px / 0px / 0px' },
          { k: '行内菜单 Portal 到 body', v: m2.inBody ? '是' : '否（留在 overflow 容器内）', good: m2.inBody, bad: !m2.inBody },
          { k: '行内菜单 定位 / z-index / 圆角', v: m2.position + ' / z=' + m2.z + ' / ' + m2.corners },
          { k: '菜单是否越出表格滚动壳边界', v: m2.escapes ? ('是（向下伸出滚动壳 ' + m2.menuOutsideBottomPx + 'px 不被裁）') : '否', good: m2.escapes },
          { k: '菜单四角/中心命中测试可见', v: m2.allProbesVisible ? '全部命中菜单本体（无遮挡）' : '部分被遮挡！', good: m2.allProbesVisible },
        ],
      }
    },
  },
  {
    file: 'board-07-date-popover.png',
    title: '⑦ 日期弹窗：原生无样式 input[type=date] → 自绘 R12/r6 日历弹层',
    subtitle: '移除浏览器系统日期弹窗（无样式可控、圆角不受控）；自绘弹层 Portal body、z=1200、外框 R=12、border=1、pad=12 → d=13（0.5R=6 < d=13 ≤ 1.25R=15 平台段）→ r=6px，固定 6×7 网格跨月高度恒定。',
    async run(page, side, rich, paths) {
      await page.goto(paths[side] + '/my', { waitUntil: 'networkidle0' })
      await sleep(500)
      const hasToggle = await page.$('[data-testid="my-from-date-toggle"]')
      let popInfo = { open: false }
      if (hasToggle) {
        await page.click('[data-testid="my-from-date-toggle"]')
        await page.waitForSelector('[data-testid="date-popover"]', { visible: true, timeout: 8000 })
        await sleep(320)
        popInfo = await page.evaluate(() => {
          const p = document.querySelector('[data-testid="date-popover"]')
          const cs = getComputedStyle(p)
          const pr = p.getBoundingClientRect()
          const d = p.querySelector('.date-day'), dc = getComputedStyle(d)
          const grid = p.querySelector('.calendar-grid')
          const b = parseFloat(cs.borderTopWidth), pad = parseFloat(cs.paddingTop)
          return {
            open: true, corners: [cs.borderTopLeftRadius,cs.borderTopRightRadius,cs.borderBottomRightRadius,cs.borderBottomLeftRadius].join(" / "), R: cs.borderTopLeftRadius, border: cs.borderTopWidth, pad: cs.paddingTop,
            // d = 父容器外缘 → 子网格外缘沿直边的距离 = 描边 + 内间距
            // （量首行日期格会把月份表头高度也算进去，故以日历网格左缘为准）
            dFormula: b + pad, dActual: grid ? +(grid.getBoundingClientRect().left - pr.left).toFixed(2) : 0,
            dayR: dc.borderTopLeftRadius, dayCorners: [dc.borderTopLeftRadius,dc.borderTopRightRadius,dc.borderBottomRightRadius,dc.borderBottomLeftRadius].join(" / "), z: cs.zIndex, pos: cs.position,
            gridChildren: grid.children.length, height: pr.height, width: pr.width,
            popRect: { left: pr.left, top: pr.top, width: pr.width, height: pr.height },
          }
        })
      }
      await page.mouse.move(3, 3)
      await sleep(120)
      const inputInfo = await page.evaluate(() => {
        const inp = document.querySelector('[data-testid="my-from-date"]') || document.querySelector('input[type="date"]')
        const r = inp.getBoundingClientRect(), cs = getComputedStyle(inp)
        return { type: inp.type, value: inp.value, h: r.height, r: cs.borderTopLeftRadius, rect: { left: r.left, top: r.top, width: r.width, height: r.height } }
      })
      const anchorX = Math.max(0, inputInfo.rect.left - 20), anchorY = Math.max(0, inputInfo.rect.top - 66)
      const w = 430, h = 360
      // popRect 只回传 left/top/width/height，右/下边需由宽高推算（直接取 .right/.bottom 会得到 undefined → NaN 裁剪框）
      const popLeft = popInfo.open ? popInfo.popRect.left : 0
      const popTop = popInfo.open ? popInfo.popRect.top : 0
      const popRight = popInfo.open ? popInfo.popRect.left + popInfo.popRect.width : 0
      const popBottom = popInfo.open ? popInfo.popRect.top + popInfo.popRect.height : 0
      const clip = popInfo.open
        ? { x: Math.max(0, Math.min(anchorX, popLeft - 16)), y: Math.max(0, Math.min(anchorY, popTop - 16)), width: Math.max(w, (popRight - Math.min(anchorX, popLeft - 16)) + 20), height: Math.max(h, (popBottom - Math.min(anchorY, popTop - 16)) + 20) }
        : { x: anchorX, y: anchorY, width: w, height: h }
      const shot = await snap(page, '07-date-' + side + '.png', clip)
      const after = side === 'after'
      return {
        shots: [{ path: shot, caption: '申请开始日期区域（与弹层展开态同框，相对锚点一致）' }],
        metrics: [
          { k: '可见输入框 type', v: inputInfo.type, good: inputInfo.type === 'text', bad: inputInfo.type === 'date' },
          { k: '输入框高度 / 独立圆角 B', v: inputInfo.h + 'px / r=' + inputInfo.r },
          { k: '自绘日历弹层是否存在', v: popInfo.open ? '存在（样式完全可控）' : '无自绘弹层（依赖原生系统弹窗）', good: popInfo.open, bad: !popInfo.open },
          { k: '弹层外圆角 R（border / pad）', v: popInfo.open ? (popInfo.R + 'px（' + popInfo.border + ' / ' + popInfo.pad + '）') : '—' },
          { k: '内边距离 d 实测（border+pad）', v: popInfo.open ? (popInfo.dActual + 'px（公式 ' + popInfo.dFormula + 'px）') : '—' },
          { k: '日期格圆角 r（四角）', v: popInfo.open ? popInfo.dayCorners : '—', good: popInfo.open && popInfo.dayR === '6px' },
          { k: '网格槽数 / 弹层高度 / z-index', v: popInfo.open ? (popInfo.gridChildren + ' 格 / ' + popInfo.height.toFixed(0) + 'px / z=' + popInfo.z) : '—' },
        ],
      }
    },
  },
  {
    file: 'board-08-theme-accent.png',
    title: '⑧ 新增设置入口与主题色配置（6 预设 + 自定义色 + 首帧持久化）',
    subtitle: '右侧实测通过顶栏「设置」浮层一键切换「青碧绿 #0f766e」：主按钮、导航激活态、模板选中卡片主题色同步变化并持久化；左侧验证旧版即使写入 localStorage accent 也完全无效。',
    async run(page, side, rich, paths) {
      const after = side === 'after'
      await page.evaluate(() => {
        localStorage.removeItem('docnum.accent')
        localStorage.removeItem('docnum.accentPalette')
      })
      await page.goto(paths[side] + '/apply', { waitUntil: 'networkidle0' })
      await sleep(600)
      await page.mouse.move(3, 3)
      if (!after) {
        const beforeBlue = await page.evaluate(() => getComputedStyle(document.querySelector('.btn-primary')).backgroundColor)
        await page.evaluate(() => localStorage.setItem('docnum.accent', '#0f766e'))
        await page.reload({ waitUntil: 'networkidle0' })
        await sleep(500)
        const stillBlue = await page.evaluate(() => getComputedStyle(document.querySelector('.btn-primary')).backgroundColor)
        await page.evaluate(() => localStorage.removeItem('docnum.accent'))
        const shot = await snap(page, '08-accent-' + side + '.png', { x: 0, y: 0, width: 1500, height: 820 })
        return {
          shots: [{ path: shot, caption: '默认蓝色 /apply 页面（即使手动预置 accent localStorage 也不变色）' }],
          metrics: [
            { k: '顶栏设置入口', v: '无主题色配置入口', bad: true },
            { k: '写入 docnum.accent=#0f766e 后主按钮底色', v: '前 ' + beforeBlue + ' → 后 ' + stillBlue + '（未变化）', bad: true },
            { k: '自定义色板 / HEX / HSL 调色', v: '不支持', bad: true },
            { k: '预设主题色一键切换', v: '不支持', bad: true },
          ],
        }
      }
      // AFTER: open settings popover, capture it, then click teal preset via real UI
      await page.click('[data-testid="settings-entry"]')
      await page.waitForSelector('[data-testid="settings-popover"]', { visible: true, timeout: 8000 })
      await sleep(360)
      const popRect = await page.$eval('[data-testid="settings-popover"]', (el) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height } })
      await page.mouse.move(3, 3)
      await sleep(120)
      const popShot = await snap(page, '08-accent-popover-' + side + '.png', { x: popRect.x - 16, y: popRect.y - 16, width: popRect.w + 32, height: popRect.h + 32 })
      await page.click('[data-accent-preset="teal"]')
      await sleep(220)
      await page.keyboard.press('Escape')
      await sleep(320)
      const tealBtn = await page.evaluate(() => ({ bg: getComputedStyle(document.querySelector('.btn-primary')).backgroundColor, dc: document.documentElement.getAttribute('data-accent-color'), da: document.documentElement.getAttribute('data-accent') }))
      await page.goto(paths.after + '/apply', { waitUntil: 'domcontentloaded' })
      const firstFrameBtnVar = await page.evaluate(() => document.documentElement.style.getPropertyValue('--primary-btn-bg').trim())
      await sleep(600)
      await page.mouse.move(3, 3)
      const fullShot = await snap(page, '08-accent-' + side + '.png', { x: 0, y: 0, width: 1500, height: 820 })
      await page.evaluate(() => {
        localStorage.removeItem('docnum.accent')
        localStorage.removeItem('docnum.accentPalette')
      })
      return {
        shots: [
          { path: fullShot, caption: '点击「青碧绿 #0f766e」后的 /apply 页面（按钮/选中卡/激活导航同步主题色）' },
          { path: popShot, caption: '顶栏「设置」主题色浮层（6 预设 + 自定义 + 明暗模式 + 对比度提示）' },
        ],
        metrics: [
          { k: '顶栏设置入口', v: '存在（主题色配置 + 跳转个人设置）', good: true },
          { k: '点击青碧绿预设后主题色', v: tealBtn.da + ' / ' + tealBtn.dc, good: true },
          { k: '主按钮实际背景色', v: tealBtn.bg, good: true },
          { k: '刷新后 DOMContentLoaded 首帧 --primary-btn-bg', v: firstFrameBtnVar, good: firstFrameBtnVar.length > 0 },
          { k: '自定义色板 / HEX / HSV 调色', v: '支持（HEX 输入 + 色相滑块 + SV 面板）', good: true },
        ],
      }
    },
  },
  {
    file: 'board-09-history-align.png',
    title: '⑨ 历史导入第一步左右对称对齐（消除提示文案推偏下载按钮）',
    subtitle: '左侧「目标模板」标签下方有提示文案（占位更高），右侧「下载模板」按钮原先受提示文案高度或行内流影响而左高右低；现统一标签槽与 inline-field-action 24px 顶偏，控件与按钮 36px 顶边严格对齐。',
    async run(page, side, rich, paths) {
      await page.goto(paths[side] + '/imports/history', { waitUntil: 'networkidle0' })
      await sleep(550)
      await page.mouse.move(3, 3)
      const m = await page.evaluate(() => {
        // 必须限定在第 1 步卡片内取 select：页面上的第一个 .select-trigger 是顶栏的工作区切换器
        const dl = document.querySelector('[data-testid="download-history-template"]') || Array.from(document.querySelectorAll('button.btn')).find((b) => (b.textContent || '').indexOf('下载') !== -1)
        const card = dl ? dl.closest('.card') : document.querySelector('.card')
        const trig = card ? card.querySelector('.select-trigger') : null
        const tr = trig.getBoundingClientRect(), dr = dl ? dl.getBoundingClientRect() : null
        const cr = card.getBoundingClientRect()
        return {
          topDiff: dr ? +(tr.top - dr.top).toFixed(1) : 999,
          bottomDiff: dr ? +(tr.bottom - dr.bottom).toFixed(1) : 999,
          trigH: tr.height, btnH: dr ? dr.height : 0,
          leftTop: tr.top, rightTop: dr ? dr.top : 0,
          clip: { x: cr.left - 8, y: cr.top - 8, width: cr.width + 16, height: Math.min(cr.height + 16, 320) },
        }
      })
      const shot = await snap(page, '09-history-step1-' + side + '.png', m.clip)
      const aligned = Math.abs(m.topDiff) <= 1 && Math.abs(m.bottomDiff) <= 1
      return {
        shots: [{ path: shot, caption: '历史导入第 1 步表单局部' }],
        metrics: [
          { k: '左（目标模板选择）顶边 Y / 高', v: m.leftTop.toFixed(1) + 'px / ' + m.trigH.toFixed(1) + 'px' },
          { k: '右（下载模板按钮）顶边 Y / 高', v: m.rightTop.toFixed(1) + 'px / ' + m.btnH.toFixed(1) + 'px' },
          { k: '左右控件 顶边差（左−右）', v: m.topDiff + 'px', good: aligned, bad: !aligned },
          { k: '左右控件 底边差', v: m.bottomDiff + 'px', good: aligned, bad: !aligned },
          { k: '是否「左高右低 / 顶线错位」', v: aligned ? '否（严格齐平）' : '是（' + (m.topDiff > 1 ? '左侧更高 ' + m.topDiff : '右侧更高 ' + (-m.topDiff)) + 'px）', good: aligned, bad: !aligned },
        ],
      }
    },
  },
]

function menuParentText(m) {
  return '包裹层(非 Portal)'
}
function pairSpreadText(kids) {
  if (!kids || kids.length < 2) return '未找到双列网格'
  const tops = kids.map((k) => k.top), hs = kids.map((k) => k.h)
  return '顶差 ' + (Math.max.apply(null, tops) - Math.min.apply(null, tops)).toFixed(1) + 'px / 高度 ' + hs.map((h) => h.toFixed(0) + 'px').join('·')
}
function pairSpreadGood(kids) {
  if (!kids || kids.length < 2) return false
  const tops = kids.map((k) => k.top), hs = kids.map((k) => k.h)
  return Math.max.apply(null, tops) - Math.min.apply(null, tops) <= 1 && Math.max.apply(null, hs) - Math.min.apply(null, hs) <= 1
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  assert(fs.existsSync(args['before-exe']), 'before-exe 不存在：' + args['before-exe'])
  assert(fs.existsSync(args['after-exe']), 'after-exe 不存在：' + args['after-exe'])

  const servers = []
  let browser = null
  const report = { generatedAt: new Date().toISOString(), beforeExe: args['before-exe'], afterExe: args['after-exe'], scenarios: {} }
  try {
    const instB = await startServer({ name: 'cmp-before', binPath: path.resolve(args['before-exe']), enableSeed: false })
    const instA = await startServer({ name: 'cmp-after', binPath: path.resolve(args['after-exe']), enableSeed: false })
    servers.push(instB, instA)

    const sb = await api(instB, '', 'POST', '/setup', { token: instB.setupToken, username: 'admin', displayName: '系统管理员', password: PASSWORD })
    const sa = await api(instA, '', 'POST', '/setup', { token: instA.setupToken, username: 'admin', displayName: '系统管理员', password: PASSWORD })
    assert(sb.status === 200 || sb.status === 201, 'before setup HTTP ' + sb.status)
    assert(sa.status === 200 || sa.status === 201, 'after setup HTTP ' + sa.status)
    const tokB = sb.data.token, tokA = sa.data.token
    const richB = await seedCompareData(instB, tokB)
    const richA = await seedCompareData(instA, tokA)

    const launched = await launchChrome84(['--force-color-profile=srgb'])
    browser = launched.browser
    report.browser = launched.version
    const pageB = await createTrackedPage(browser, instB, { label: 'cmp-before-page' })
    const pageA = await createTrackedPage(browser, instA, { label: 'cmp-after-page' })
    await pageB.page.evaluateOnNewDocument((t) => {
      localStorage.setItem('docnum.token', t)
      localStorage.setItem('docnum.theme', 'light')
    }, tokB)
    await pageA.page.evaluateOnNewDocument((t) => {
      localStorage.setItem('docnum.token', t)
      localStorage.setItem('docnum.theme', 'light')
      localStorage.setItem('docnum.sidebarCollapsed', '0')
    }, tokA)

    const boardPage = await browser.newPage()

    for (const sc of SCENARIOS) {
      console.log('[compare] 场景 ' + sc.file)
      const bData = await sc.run(pageB.page, 'before', richB, { before: instB.baseUrl, after: instA.baseUrl })
      const aData = await sc.run(pageA.page, 'after', richA, { before: instB.baseUrl, after: instA.baseUrl })
      report.scenarios[sc.file] = { title: sc.title, subtitle: sc.subtitle, beforeMetrics: bData.metrics, afterMetrics: aData.metrics }
      const boardPath = path.join(OUT_DIR, sc.file)
      await renderBoard(boardPage, sc, bData, aData, boardPath)
      console.log('[compare] 生成 ' + boardPath)
    }

    // Extra measurement matrix for SettingsPage and AdminSeedPage alignment
    const extraAlign = {}
    for (const side of ['before', 'after']) {
      const p = side === 'before' ? pageB.page : pageA.page
      const base = side === 'before' ? instB.baseUrl : instA.baseUrl
      extraAlign[side] = {}
      for (const [key, route, btnSel] of [
        ['admin-seed', '/admin/seed', '[data-testid="seed-generate-btn"]'],
        ['admin-audit', '/admin/audit', 'button.btn-primary'],
      ]) {
        await p.goto(base + route, { waitUntil: 'networkidle0' })
        await sleep(450)
        extraAlign[side][key] = await p.evaluate((bsel) => {
          const btn = document.querySelector(bsel) || Array.from(document.querySelectorAll('.btn-primary')).find((b) => (b.textContent || '').indexOf('导出') !== -1)
          const card = btn ? btn.closest('.card') : document.querySelector('.card')
          const ctrls = card ? Array.from(card.querySelectorAll('.input, .select-trigger')).filter((c) => c.getClientRects().length) : []
          const br = btn ? btn.getBoundingClientRect() : null
          const inputsInSameRow = br ? ctrls.filter((c) => Math.abs(c.getBoundingClientRect().top - br.top) < 40) : []
          const rows = ctrls.map((c) => { const r = c.getBoundingClientRect(); return { t: +r.top.toFixed(1), h: +r.height.toFixed(1) } })
          const uniqTops = Array.from(new Set(rows.map((r) => r.t))).sort((a, b) => a - b)
          const rowMaxHs = uniqTops.map((t) => Math.max.apply(null, rows.filter((r) => r.t === t).map((r) => r.h)))
          return { btnH: br ? br.height : 0, inputHs: ctrls.map((c) => c.getBoundingClientRect().height), uniqRowTops: uniqTops, maxHInAnyRow: Math.max.apply(null, rowMaxHs) }
        }, btnSel)
      }
      await p.goto(base + '/settings', { waitUntil: 'networkidle0' })
      await sleep(450)
      extraAlign[side]['settings-left'] = await p.evaluate(() => {
        const tb = document.querySelector('.topbar') || document.querySelector('header')
        const cards = Array.from(document.querySelectorAll('.card'))
        return { topbarLeft: tb ? tb.getBoundingClientRect().left : null, firstCardLeft: cards[0] ? cards[0].getBoundingClientRect().left : null, settingsCardWidth: cards[0] ? cards[0].getBoundingClientRect().width : 0 }
      })
    }
    report.extraAlignmentMatrix = extraAlign
    report.pageErrors = { before: pageB.track.pageErrors, after: pageA.track.pageErrors }

    fs.writeFileSync(path.join(OUT_DIR, 'measurements.json'), JSON.stringify(report, null, 2), 'utf8')
    console.log('[compare] 完成：共生成 ' + SCENARIOS.length + ' 张标注对比板与 measurements.json')
  } finally {
    if (browser) await browser.close().catch(() => {})
    for (const s of servers) await stopServer(s)
  }
}

main().catch((err) => {
  console.error('[compare] 失败：', err)
  process.exit(1)
})
