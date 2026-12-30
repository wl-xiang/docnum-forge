// Chrome 84 Flexbox `gap` layout polyfill.
//
// Background (verified empirically on real Chrome 84.0.4147.0, CSS1Compat standards mode):
// Chrome 84 parses `display:flex; gap:12px` and reports computed `columnGap: "12px"`, yet lays out
// flex items with ZERO actual spacing (next.left === prev.right). CSS Grid `gap` works correctly.
//
// This module feature-detects real flex `gap` layout once at startup. Browsers where native flex
// gap layout works (Chrome 85+/modern Chromium) do nothing at all and use native CSS `gap`.
// On affected engines it measures in-flow flex items (ignoring position:absolute/fixed elements)
// and applies exact margins:
//   - horizontal spacing via `marginRight` on the preceding item (works alongside `margin-left:auto`)
//   - vertical wrapping spacing via `marginBottom` on the last item of the previous visual row
//   - column-direction spacing via `marginBottom` on each item before the next in-flow item
// Original inline margins are saved and restored before every measurement pass, so margins never accumulate.

interface SavedMargins {
  mr: string
  mt: string
  mb: string
}

interface ReadBox {
  el: HTMLElement | null
  top: number
  bottom: number
  left: number
  mr: number
  mb: number
}

interface WriteOp {
  el: HTMLElement
  prop: 'marginRight' | 'marginBottom'
  value: string
}

export function installFlexGapPolyfill(): boolean {
  if (typeof document === 'undefined' || typeof window === 'undefined') return false
  if ((window as unknown as { __FLEX_GAP_POLYFILL__?: string }).__FLEX_GAP_POLYFILL__) return true

  // 1. Feature detection: does `gap` actually create physical space between flex items?
  const probe = document.createElement('div')
  probe.style.cssText = 'position:absolute;left:-9999px;top:-9999px;width:200px;display:flex;gap:12px;visibility:hidden;pointer-events:none;'
  const a = document.createElement('div')
  a.style.cssText = 'width:10px;height:10px;flex:none;'
  const b = document.createElement('div')
  b.style.cssText = 'width:10px;height:10px;flex:none;'
  probe.appendChild(a)
  probe.appendChild(b)
  ;(document.body || document.documentElement).appendChild(probe)
  const actualGap = b.getBoundingClientRect().left - a.getBoundingClientRect().right
  if (probe.parentNode) probe.parentNode.removeChild(probe)
  if (actualGap >= 11) return false // Native flex gap layout works — do not interfere.

  if (typeof MutationObserver === 'undefined') return false

  const activeContainers: Set<HTMLElement> = new Set()
  const trackedChildren: Map<HTMLElement, SavedMargins> = new Map()
  let scheduled = false
  let applying = false

  function buildSelectorList(): string {
    const selectors: string[] = ['[style*="gap"]']
    const sheets = document.styleSheets
    for (let i = 0; i < sheets.length; i++) {
      try {
        collectRules(sheets[i].cssRules, selectors)
      } catch {
        // Cross-origin stylesheets (none expected under CSP default-src 'self') — ignore safely.
      }
    }
    const filtered: string[] = []
    const seen: Record<string, boolean> = {}
    for (let i = 0; i < selectors.length; i++) {
      const s = selectors[i]
      if (!s || s.indexOf('::') !== -1 || seen[s]) continue
      seen[s] = true
      filtered.push(s)
    }
    return filtered.join(',')
  }

  function collectRules(rules: CSSRuleList, out: string[]): void {
    if (!rules) return
    for (let i = 0; i < rules.length; i++) {
      const r = rules[i] as CSSStyleRule & { cssRules?: CSSRuleList }
      if (r.selectorText && r.style) {
        const st = r.style
        if (st.gap || st.columnGap || st.rowGap || st.gridGap) out.push(r.selectorText)
      }
      if (r.cssRules) collectRules(r.cssRules, out)
    }
  }

  function restoreTracked(): void {
    trackedChildren.forEach((saved, node) => {
      if (!node.isConnected) {
        trackedChildren.delete(node)
        return
      }
      node.style.marginRight = saved.mr
      node.style.marginTop = saved.mt
      node.style.marginBottom = saved.mb
    })
  }

  function isInFlowElement(node: Node): HTMLElement | null {
    if (node.nodeType !== 1) return null
    const el = node as HTMLElement
    const cs = window.getComputedStyle(el)
    if (cs.position === 'absolute' || cs.position === 'fixed') return null
    if (cs.display === 'none' || cs.visibility === 'hidden') return null
    return el
  }

  function applyPass(): void {
    if (applying) return
    applying = true
    observer.disconnect()
    try {
      // (A) Restore all previously applied inline margins so geometry & computed margins are pristine.
      restoreTracked()

      // (B) Refresh candidate set (both newly matching elements and existing containers for cleanup).
      const sel = buildSelectorList()
      if (sel) {
        const found = document.querySelectorAll(sel)
        for (let i = 0; i < found.length; i++) {
          activeContainers.add(found[i] as HTMLElement)
        }
      }

      // (C) Read phase — batch all geometry/computed reads, then queue writes without interleaved layout thrash.
      const ops: WriteOp[] = []
      const toWriteTouch: HTMLElement[] = []
      activeContainers.forEach((container) => {
        if (!container.isConnected) {
          activeContainers.delete(container)
          return
        }
        const cs = window.getComputedStyle(container)
        const d = cs.display
        if (d !== 'flex' && d !== 'inline-flex') return
        let colGap = parseFloat(cs.columnGap)
        let rowGap = parseFloat(cs.rowGap)
        if (isNaN(colGap)) colGap = 0
        if (isNaN(rowGap)) rowGap = 0
        if (colGap <= 0.1 && rowGap <= 0.1) return

        const isColumn = (cs.flexDirection || 'row').indexOf('column') === 0
        const childNodes = container.childNodes
        const seq: ReadBox[] = []
        for (let i = 0; i < childNodes.length; i++) {
          const n = childNodes[i]
          if (n.nodeType === 3) {
            const txt = n.nodeValue || ''
            if (txt.replace(/\s+/g, '').length > 0) {
              // Non-whitespace bare text forms an anonymous flex item.
              seq.push({ el: null, top: 0, bottom: 0, left: 0, mr: 0, mb: 0 })
            }
            continue
          }
          const el = isInFlowElement(n)
          if (!el) continue
          const r = el.getBoundingClientRect()
          const ecs = window.getComputedStyle(el)
          const mr = parseFloat(ecs.marginRight)
          const mb = parseFloat(ecs.marginBottom)
          seq.push({ el, top: r.top, bottom: r.bottom, left: r.left, mr: isNaN(mr) ? 0 : mr, mb: isNaN(mb) ? 0 : mb })
        }

        for (let i = 0; i < seq.length; i++) {
          const cur = seq[i]
          if (!cur.el) continue
          const next = i + 1 < seq.length ? seq[i + 1] : null
          if (!next) continue

          if (isColumn) {
            if (next.el) {
              // Column stacking: only apply vertical gap when next item is below (not in a next wrapped column)
              if (next.top >= cur.bottom - 2 || (next.left >= cur.left - 2 && next.left < cur.left + 20)) {
                ops.push({ el: cur.el, prop: 'marginBottom', value: (cur.mb + rowGap).toFixed(2) + 'px' })
                toWriteTouch.push(cur.el)
              }
            } else {
              ops.push({ el: cur.el, prop: 'marginBottom', value: (cur.mb + rowGap).toFixed(2) + 'px' })
              toWriteTouch.push(cur.el)
            }
          } else {
            // Row direction
            if (!next.el) {
              // Next is bare text (anonymous flex item on same line) -> push right by columnGap
              ops.push({ el: cur.el, prop: 'marginRight', value: (cur.mr + colGap).toFixed(2) + 'px' })
              toWriteTouch.push(cur.el)
            } else {
              const sameRow = next.top < cur.bottom - 2 && next.bottom > cur.top + 2
              if (sameRow) {
                if (colGap > 0.1) {
                  ops.push({ el: cur.el, prop: 'marginRight', value: (cur.mr + colGap).toFixed(2) + 'px' })
                  toWriteTouch.push(cur.el)
                }
              } else if (rowGap > 0.1) {
                // cur is the last item on this visual row -> push next row down with marginBottom
                ops.push({ el: cur.el, prop: 'marginBottom', value: (cur.mb + rowGap).toFixed(2) + 'px' })
                toWriteTouch.push(cur.el)
              }
            }
          }
        }
      })

      // (D) Write phase — all writes together. Save original inline styles once per element.
      for (let i = 0; i < toWriteTouch.length; i++) {
        const el = toWriteTouch[i]
        if (!trackedChildren.has(el)) {
          trackedChildren.set(el, { mr: el.style.marginRight, mt: el.style.marginTop, mb: el.style.marginBottom })
        }
      }
      for (let i = 0; i < ops.length; i++) {
        const op = ops[i]
        op.el.style[op.prop] = op.value
      }
    } finally {
      observer.takeRecords()
      observer.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['style', 'class', 'hidden'],
      })
      applying = false
    }
  }

  // Microtask scheduling runs inside the same frame right after React DOM mutations and BEFORE browser paint.
  function schedule(): void {
    if (scheduled) return
    scheduled = true
    Promise.resolve().then(() => {
      scheduled = false
      applyPass()
    })
  }

  const observer = new MutationObserver(() => {
    if (!applying) schedule()
  })

  ;(window as unknown as { __FLEX_GAP_POLYFILL__: string }).__FLEX_GAP_POLYFILL__ = 'chrome84-flex-margin-active'
  applyPass()
  window.addEventListener('resize', schedule, { passive: true } as EventListenerOptions)
  window.addEventListener('load', schedule)
  return true
}
