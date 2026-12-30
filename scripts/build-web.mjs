import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { createRequire } from 'node:module'
import {
  ARTIFACTS_DIR,
  DIST_DIR,
  NODE_BIN,
  ROOT,
  WEB_DIR,
  ensureDir,
  listFilesRecursive,
  run,
} from './lib.mjs'

const requireFromWeb = createRequire(path.join(WEB_DIR, 'package.json'))
const postcss = requireFromWeb('postcss')

const report = {
  startedAt: new Date().toISOString(),
  steps: [],
  chrome84Violations: [],
  externalLinkViolations: [],
  whitelistedInertStrings: [],
  htmlCspViolations: [],
  sizes: [],
  pass: false,
}

function log(s) {
  console.log('[build-web] ' + s)
}

function runGateStep(name, fn) {
  log('—— ' + name + ' ——')
  fn()
  report.steps.push({ name, status: 'pass' })
}

try {
  // 0. Frontend unit tests (Vitest)
  log('运行前端单元测试（Vitest）...')
  const vt = await run(
    NODE_BIN,
    [path.join(WEB_DIR, 'node_modules', 'vitest', 'vitest.mjs'), 'run', '--reporter=verbose'],
    { cwd: WEB_DIR, logFile: path.join(ARTIFACTS_DIR, 'test-web.log') }
  )
  if (vt.code !== 0) throw new Error('Vitest 前端单元测试失败，退出码 ' + vt.code)

  // 1. Typecheck + production build to ../dist (single-file bundle output dir for go:embed)
  log('TypeScript 严格类型检查...')
  const tsc = await run(
    NODE_BIN,
    [path.join(WEB_DIR, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', 'tsconfig.json', '--noEmit'],
    { cwd: WEB_DIR }
  )
  if (tsc.code !== 0) throw new Error('TypeScript 类型检查失败，退出码 ' + tsc.code)

  log('执行 Vite 生产构建（target: chrome84）...')
  const vite = await run(
    NODE_BIN,
    [path.join(WEB_DIR, 'node_modules', 'vite', 'bin', 'vite.js'), 'build'],
    { cwd: WEB_DIR }
  )
  if (vite.code !== 0) throw new Error('Vite 构建失败，退出码 ' + vite.code)

  const cssFiles = listFilesRecursive(DIST_DIR, ['.css'])
  const jsFiles = listFilesRecursive(DIST_DIR, ['.js'])
  const htmlFiles = listFilesRecursive(DIST_DIR, ['.html'])

  // 2. Chrome 84 compatibility gate
  runGateStep('Chrome 84 兼容性门禁（CSS AST + 选择器 + JS 语法扫描）', () => {
    const forbiddenCssProps = new Set([
      'aspect-ratio',
      'inset',
      'accent-color',
      'text-underline-offset',
      'scrollbar-width',
      '-ms-accent-color',
    ])
    const forbiddenSelectorSubstr = [':has(', ':is(', ':where(', ':focus-visible']
    const forbiddenCssText = ['oklch(', 'color-mix(', '@container', 'subgrid']

    for (const f of cssFiles) {
      const rel = path.relative(ROOT, f)
      const css = fs.readFileSync(f, 'utf8')
      const root = postcss.parse(css, { from: f })
      root.walk((node) => {
        if (node.type === 'rule') {
          const parent = node.parent
          if (parent && parent.type === 'rule') {
            report.chrome84Violations.push({ file: rel, kind: 'css-nesting', detail: node.selector })
          }
          const sel = node.selectors ? node.selectors.join(',') : node.selector || ''
          for (const bad of forbiddenSelectorSubstr) {
            if (sel.includes(bad)) {
              report.chrome84Violations.push({ file: rel, kind: 'selector', rule: bad, selector: sel.slice(0, 160) })
            }
          }
        } else if (node.type === 'decl') {
          if (forbiddenCssProps.has(node.prop.toLowerCase())) {
            report.chrome84Violations.push({ file: rel, kind: 'property', prop: node.prop, value: node.value })
          }
        } else if (node.type === 'atrule') {
          if (node.name === 'container' || node.name === 'scope') {
            report.chrome84Violations.push({ file: rel, kind: 'at-rule', detail: '@' + node.name })
          }
        }
      })
      for (const bad of forbiddenCssText) {
        if (css.includes(bad)) {
          report.chrome84Violations.push({ file: rel, kind: 'css-text', rule: bad })
        }
      }
    }

    const forbiddenJs = [
      { label: 'Array/String.prototype.at()', re: /(?:\?\.|\.)at\s*\(/ },
      { label: 'Object.hasOwn', re: /\bObject\.hasOwn\b/ },
      { label: 'structuredClone', re: /\bstructuredClone\s*\(/ },
      { label: 'String.prototype.replaceAll', re: /\.replaceAll\s*\(/ },
      { label: 'Logical assignment ??=', re: /\?\?=/ },
      { label: 'Logical assignment ||= / &&=', re: /\|\|=|&&=/ },
      { label: 'Intl.Segmenter', re: /\bIntl\.Segmenter\b/ },
      { label: 'Array.prototype.findLast', re: /\.findLast\s*\(/ },
      { label: 'Object.groupBy', re: /\bObject\.groupBy\b/ },
      { label: 'crypto.randomUUID (Chrome 92+)', re: /\brandomUUID\s*\(/ },
      { label: 'AbortSignal.any', re: /\bAbortSignal\.any\b/ },
    ]
    for (const f of jsFiles) {
      const rel = path.relative(ROOT, f)
      const js = fs.readFileSync(f, 'utf8')
      for (const rule of forbiddenJs) {
        const m = rule.re.exec(js)
        if (m) {
          const idx = m.index
          report.chrome84Violations.push({
            file: rel,
            kind: 'js-api',
            rule: rule.label,
            context: js.slice(Math.max(0, idx - 40), idx + 80),
          })
        }
      }
    }

    if (report.chrome84Violations.length > 0) {
      console.error(JSON.stringify(report.chrome84Violations.slice(0, 20), null, 2))
      throw new Error('Chrome 84 兼容性门禁失败：命中 ' + report.chrome84Violations.length + ' 处禁用语法/API')
    }
    log('Chrome 84 门禁通过：0 处 :has/:is/:where/aspect-ratio/inset/CSS嵌套/oklch/新 JS API。')
  })

  // 3. External link & CSP script gate
  runGateStep('外链扫描与 CSP 内联脚本门禁（§7.6）', () => {
    const ALLOWED_INERT_STRINGS = [
      'http://www.w3.org/2000/svg',
      'http://www.w3.org/1999/xhtml',
      'http://www.w3.org/1999/xlink',
      'http://www.w3.org/XML/1998/namespace',
      'http://www.w3.org/1998/Math/MathML',
      'https://reactjs.org/docs/error-decoder.html?invariant=',
      'https://reactrouter.com/v6/upgrading/future#v7_relativesplatpath',
      'https://reactrouter.com/v6/upgrading/future#v7_starttransition',
    ]
    const allowedSet = new Set(ALLOWED_INERT_STRINGS)
    const seenAllowed = new Set()

    const allFiles = [...htmlFiles, ...cssFiles, ...jsFiles]
    const urlRe = /https?:\/\/[A-Za-z0-9._~:/?#[\]@!$&'()*+,;=%-]+|\/\/cdn\.[A-Za-z0-9._~:/?#[\]@!$&'()*+,;=%-]+/g

    for (const f of allFiles) {
      const rel = path.relative(ROOT, f)
      const content = fs.readFileSync(f, 'utf8')
      const matches = content.match(urlRe) || []
      for (const m of matches) {
        if (m.startsWith('//cdn.')) {
          report.externalLinkViolations.push({ file: rel, kind: 'cdn-ref', value: m })
          continue
        }
        if (allowedSet.has(m)) {
          seenAllowed.add(m)
        } else {
          const idx = content.indexOf(m)
          report.externalLinkViolations.push({
            file: rel,
            kind: 'external-url',
            value: m,
            context: content.slice(Math.max(0, idx - 30), idx + m.length + 30),
          })
        }
      }

      // CSS url() / @import external resource refs (fragment url(#...) is fine).
      if (f.endsWith('.css')) {
        const urlFnRe = /url\(\s*['"]?([^'")]+)['"]?\s*\)/g
        let um
        while ((um = urlFnRe.exec(content))) {
          const target = um[1].trim()
          if (/^(https?:)?\/\//i.test(target)) {
            report.externalLinkViolations.push({ file: rel, kind: 'css-url()', value: target })
          }
        }
      }

      // HTML src / href attributes + inline <script> ban
      if (f.endsWith('.html')) {
        const attrRe = /\b(src|href|action)\s*=\s*["']([^"']+)["']/gi
        let am
        while ((am = attrRe.exec(content))) {
          if (/^(https?:)?\/\//i.test(am[2])) {
            report.externalLinkViolations.push({ file: rel, kind: 'html-attr-external', attr: am[1], value: am[2] })
          }
        }
        const scriptTagRe = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi
        let sm
        while ((sm = scriptTagRe.exec(content))) {
          const attrs = sm[1]
          const body = sm[2]
          if (!/\bsrc\s*=/.test(attrs) && body.trim().length > 0) {
            report.htmlCspViolations.push({ file: rel, kind: 'inline-script-blocked-by-csp' })
          }
          if (!/\bsrc\s*=/.test(attrs) && body.trim().length === 0) {
            // Empty <script></script> without src is harmless but still disallowed by strict rule
            report.htmlCspViolations.push({ file: rel, kind: 'script-without-src' })
          }
        }
      }
    }

    for (const allowed of ALLOWED_INERT_STRINGS) {
      if (seenAllowed.has(allowed)) {
        report.whitelistedInertStrings.push(allowed)
      }
    }

    // Synchronous same-origin theme-init.js must exist and be loaded without async/defer
    const themeInitPath = path.join(DIST_DIR, 'theme-init.js')
    if (!fs.existsSync(themeInitPath)) {
      report.htmlCspViolations.push({ file: 'dist/theme-init.js', kind: 'missing-theme-init-file' })
    }
    const indexHtml = fs.readFileSync(path.join(DIST_DIR, 'index.html'), 'utf8')
    const themeTagRe = /<script\b[^>]*src=["'][^"']*theme-init\.js["'][^>]*><\/script>/i
    const tMatch = themeTagRe.exec(indexHtml)
    if (!tMatch) {
      report.htmlCspViolations.push({ file: 'dist/index.html', kind: 'missing-sync-theme-init-tag' })
    } else if (/\b(async|defer)\b/i.test(tMatch[0])) {
      report.htmlCspViolations.push({ file: 'dist/index.html', kind: 'theme-init-must-be-synchronous', tag: tMatch[0] })
    }

    if (report.externalLinkViolations.length > 0 || report.htmlCspViolations.length > 0) {
      console.error('外链违规:', JSON.stringify(report.externalLinkViolations.slice(0, 10), null, 2))
      console.error('CSP 脚本违规:', JSON.stringify(report.htmlCspViolations, null, 2))
      throw new Error('外链扫描或 CSP 脚本门禁失败')
    }
    log(
      '外链扫描通过：无外部资源引用、无 //cdn、HTML 无内联脚本、theme-init.js 同步加载。' +
        '其中 ' + report.whitelistedInertStrings.length + ' 个 React/W3C 内置字符串常量（命名空间标识符与错误说明文本，永不发起网络请求）已逐条精确白名单核验。'
    )
  })

  // 4. Size report
  runGateStep('产物体积检查与 gzip 统计', () => {
    const files = listFilesRecursive(DIST_DIR)
    let totalRaw = 0
    let totalGzip = 0
    for (const f of files) {
      const buf = fs.readFileSync(f)
      const gz = zlib.gzipSync(buf, { level: 9 }).length
      totalRaw += buf.length
      totalGzip += gz
      report.sizes.push({
        file: path.relative(DIST_DIR, f),
        rawBytes: buf.length,
        gzipBytes: gz,
      })
    }
    report.totalRawBytes = totalRaw
    report.totalGzipBytes = totalGzip

    const mainJs = report.sizes.filter((s) => s.file.endsWith('.js') && s.file.startsWith('assets/'))
    for (const m of mainJs) {
      // Budget: single main JS bundle gzip <= 512 KB (currently ~131 KB), generous safety ceiling.
      if (m.gzipBytes > 512 * 1024) {
        throw new Error('主 JS 包 gzip 体积超过 512 KB 预算：' + m.file + ' = ' + m.gzipBytes + ' bytes')
      }
    }
    for (const s of report.sizes.sort((a, b) => b.rawBytes - a.rawBytes)) {
      log('  ' + s.file + ': raw=' + (s.rawBytes / 1024).toFixed(1) + ' KB, gzip=' + (s.gzipBytes / 1024).toFixed(1) + ' KB')
    }
    log('产物总计: raw=' + (totalRaw / 1024).toFixed(1) + ' KB, gzip=' + (totalGzip / 1024).toFixed(1) + ' KB')
  })

  // Keep dist/ present in git so //go:embed all:dist never fails on fresh checkout;
  // write AFTER size report so .gitkeep is not counted as a web asset.
  fs.writeFileSync(path.join(DIST_DIR, '.gitkeep'), '', 'utf8')

  report.pass = true
  report.finishedAt = new Date().toISOString()
  ensureDir(ARTIFACTS_DIR)
  fs.writeFileSync(path.join(ARTIFACTS_DIR, 'web-gate-report.json'), JSON.stringify(report, null, 2), 'utf8')
  log('全部前端构建与门禁通过，报告已写入 artifacts/web-gate-report.json')
} catch (err) {
  report.pass = false
  report.error = err instanceof Error ? err.message : String(err)
  report.finishedAt = new Date().toISOString()
  ensureDir(ARTIFACTS_DIR)
  fs.writeFileSync(path.join(ARTIFACTS_DIR, 'web-gate-report.json'), JSON.stringify(report, null, 2), 'utf8')
  console.error('[build-web] FAILED: ' + report.error)
  process.exit(1)
}
