import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'

export interface AnchorRectLike {
  top: number
  left: number
  right: number
  bottom: number
  width: number
  height: number
}

export interface FloatingPositionInput {
  anchor: AnchorRectLike
  menuWidth: number
  menuHeight: number
  viewportWidth: number
  viewportHeight: number
  gap?: number
  margin?: number
  preferred?: 'bottom' | 'top'
  matchWidth?: boolean
  minWidth?: number
  maxMenuHeight?: number
  align?: 'start' | 'center' | 'end'
}

export interface FloatingPositionResult {
  top: number
  left: number
  width: number
  maxHeight: number
  placement: 'bottom' | 'top'
}

function clamp(v: number, min: number, max: number): number {
  if (max < min) return min
  return Math.min(max, Math.max(min, v))
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

/** 纯函数：下方空间不足且上方更宽裕时自动翻转，并将浮层矩形完整约束在视口内。 */
export function computeFloatingPosition(input: FloatingPositionInput): FloatingPositionResult {
  const gap = input.gap === undefined ? 6 : input.gap
  const margin = input.margin === undefined ? 8 : input.margin
  const cap = input.maxMenuHeight === undefined ? 264 : input.maxMenuHeight
  const preferred = input.preferred || 'bottom'
  const align = input.align || 'start'
  const matchWidth = input.matchWidth !== false
  const vw = Math.max(0, input.viewportWidth)
  const vh = Math.max(0, input.viewportHeight)

  const availW = Math.max(0, vw - 2 * margin)
  const desiredW = matchWidth
    ? input.anchor.width
    : Math.max(input.minWidth || 0, Math.min(input.menuWidth || input.minWidth || 200, availW))
  const width = Math.max(0, Math.min(desiredW, availW))

  const spaceBelow = vh - margin - input.anchor.bottom - gap
  const spaceAbove = input.anchor.top - margin - gap
  const estimatedH = Math.min(Math.max(0, input.menuHeight || 0), cap)
  const desiredBoxH = estimatedH > 0 ? estimatedH : cap
  let placement: 'bottom' | 'top' = preferred
  if (preferred === 'bottom' && desiredBoxH > spaceBelow && spaceAbove > spaceBelow) {
    placement = 'top'
  } else if (preferred === 'top' && desiredBoxH > spaceAbove && spaceBelow > spaceAbove) {
    placement = 'bottom'
  }

  const sideSpace = placement === 'bottom' ? spaceBelow : spaceAbove
  // maxHeight 表示允许的最大高度上限（由 cap 与可用侧向空间决定），实际元素 height:auto 按内容自然收缩。
  // 若把 maxHeight 设成当前内容高度，子面板动态展开时会被初始高度锁死导致内部裁切。
  const maxHeight = Math.max(48, Math.min(cap, sideSpace))
  const estimatedRenderedH = Math.min(desiredBoxH, maxHeight)
  const desiredTop = placement === 'bottom'
    ? input.anchor.bottom + gap
    : input.anchor.top - gap - estimatedRenderedH
  let top = clamp(desiredTop, margin, Math.max(margin, vh - margin - estimatedRenderedH))

  let desiredLeft = input.anchor.left
  if (align === 'end') desiredLeft = input.anchor.right - width
  else if (align === 'center') desiredLeft = input.anchor.left + input.anchor.width / 2 - width / 2
  const left = clamp(desiredLeft, margin, Math.max(margin, vw - margin - width))

  // 再次保证底边不越界（极小视口兜底）。
  top = clamp(top, margin, Math.max(margin, vh - margin - maxHeight))

  return {
    top: round2(top),
    left: round2(left),
    width: round2(width),
    maxHeight: round2(maxHeight),
    placement,
  }
}

export interface UseFloatingOptions {
  gap?: number
  margin?: number
  preferred?: 'bottom' | 'top'
  matchWidth?: boolean
  minWidth?: number
  maxMenuHeight?: number
  align?: 'start' | 'center' | 'end'
}

export function useFloatingPosition(
  open: boolean,
  anchorRef: RefObject<HTMLElement>,
  options?: UseFloatingOptions
) {
  const menuRef = useRef<HTMLDivElement>(null)
  const optsRef = useRef(options || {})
  optsRef.current = options || {}
  const [pos, setPos] = useState<FloatingPositionResult | null>(null)

  const update = () => {
    const anchorEl = anchorRef.current
    const menuEl = menuRef.current
    if (!anchorEl || !menuEl) return
    const r = anchorEl.getBoundingClientRect()
    // 触发器滚出可视窗口后不再让浮层漂在屏幕上
    if (r.bottom < -20 || r.top > window.innerHeight + 20 || r.right < -20 || r.left > window.innerWidth + 20) return
    const next = computeFloatingPosition({
      anchor: { top: r.top, left: r.left, right: r.right, bottom: r.bottom, width: r.width, height: r.height },
      menuWidth: menuEl.offsetWidth || 240,
      menuHeight: menuEl.scrollHeight || menuEl.offsetHeight || 240,
      viewportWidth: window.innerWidth || document.documentElement.clientWidth || 1280,
      viewportHeight: window.innerHeight || document.documentElement.clientHeight || 720,
      ...optsRef.current,
    })
    setPos((prev) => {
      if (
        prev &&
        Math.abs(prev.top - next.top) < 0.5 &&
        Math.abs(prev.left - next.left) < 0.5 &&
        Math.abs(prev.width - next.width) < 0.5 &&
        Math.abs(prev.maxHeight - next.maxHeight) < 0.5 &&
        prev.placement === next.placement
      ) {
        return prev
      }
      return next
    })
  }

  useLayoutEffect(() => {
    if (open) update()
  })

  useEffect(() => {
    if (!open) {
      setPos(null)
      return
    }
    update()
    let raf = 0
    const schedule = () => {
      if (raf) return
      raf = window.requestAnimationFrame(() => {
        raf = 0
        update()
      })
    }
    // 子组件内部展开/收起（如设置浮层展开调色盘）不会重渲染父组件，
    // 监听菜单内部 DOM 结构/class 变化以在 rAF 中重算 maxHeight 与位置。
    let mo: MutationObserver | null = null
    const menuEl = menuRef.current
    if (menuEl && typeof MutationObserver !== 'undefined') {
      mo = new MutationObserver((records) => {
        for (let i = 0; i < records.length; i++) {
          if (records[i].target !== menuEl) {
            schedule()
            return
          }
        }
      })
      mo.observe(menuEl, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['class'] })
    }
    window.addEventListener('resize', schedule)
    window.addEventListener('scroll', schedule, true)
    return () => {
      if (mo) mo.disconnect()
      window.removeEventListener('resize', schedule)
      window.removeEventListener('scroll', schedule, true)
      if (raf) window.cancelAnimationFrame(raf)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  return { menuRef, pos }
}

const FLOATING_OPEN_EVENT = 'docnum:floating-opened'
let floatingTokenSeq = 100

export function nextFloatingToken(): number {
  floatingTokenSeq += 1
  return floatingTokenSeq
}

/** 打开一个新浮层时通知所有其它浮层收起；兼容自动化脚本直接 .click() 而不触发 mousedown 的场景。 */
export function useSingleFloating(open: boolean, close: () => void): number {
  const tokenRef = useRef(0)
  if (!tokenRef.current) tokenRef.current = nextFloatingToken()
  const closeRef = useRef(close)
  closeRef.current = close
  const wasOpen = useRef(false)

  useEffect(() => {
    const onOther = (ev: Event) => {
      const detail = (ev as CustomEvent).detail as { token?: number } | undefined
      if (!detail || detail.token !== tokenRef.current) closeRef.current()
    }
    window.addEventListener(FLOATING_OPEN_EVENT, onOther)
    return () => window.removeEventListener(FLOATING_OPEN_EVENT, onOther)
  }, [])

  useEffect(() => {
    if (open && !wasOpen.current) {
      try {
        window.dispatchEvent(new CustomEvent(FLOATING_OPEN_EVENT, { detail: { token: tokenRef.current } }))
      } catch (e) {
        // non-browser guard
      }
    }
    wasOpen.current = open
  }, [open])

  return tokenRef.current
}
