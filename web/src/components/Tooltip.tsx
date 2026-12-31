import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

interface TipPos {
  top: number
  left: number
  side: 'right' | 'left' | 'bottom' | 'top'
  arrowLeft?: number
  arrowTop?: number
}

/** 自定义 Portal Tooltip，替代 Chrome 原生未换肤 title 气泡；不添加包裹节点，避免干扰 flex/grid 间距。 */
export function Tooltip({
  label,
  children,
  placement = 'right',
  delay = 160,
  offset = 10,
  disabled,
}: {
  label: string
  children: React.ReactElement
  placement?: 'right' | 'bottom'
  delay?: number
  offset?: number
  disabled?: boolean
}) {
  const localRef = useRef<HTMLElement | null>(null)
  const tipRef = useRef<HTMLDivElement>(null)
  const timerRef = useRef<number>(0)
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState<TipPos | null>(null)

  const clearTimer = () => {
    if (timerRef.current) {
      window.clearTimeout(timerRef.current)
      timerRef.current = 0
    }
  }
  const hide = () => {
    clearTimer()
    setOpen(false)
  }
  const show = () => {
    if (disabled) return
    clearTimer()
    timerRef.current = window.setTimeout(() => setOpen(true), delay)
  }

  useEffect(() => {
    return () => {
      clearTimer()
    }
  }, [])

  useLayoutEffect(() => {
    if (!open) {
      setPos(null)
      return
    }
    const update = () => {
      const anchor = localRef.current
      const tip = tipRef.current
      if (!anchor || !tip) return
      const r = anchor.getBoundingClientRect()
      const tw = tip.offsetWidth
      const th = tip.offsetHeight
      const vw = window.innerWidth || document.documentElement.clientWidth || 1280
      const vh = window.innerHeight || document.documentElement.clientHeight || 720
      if (r.bottom < 0 || r.top > vh || r.width === 0) {
        setOpen(false)
        return
      }
      if (placement === 'bottom') {
        let side: TipPos['side'] = 'bottom'
        let top = r.bottom + 8
        if (top + th > vh - 8 && r.top - th - 8 >= 8) {
          top = r.top - th - 8
          side = 'top'
        }
        const rawLeft = r.left + r.width / 2 - tw / 2
        const left = Math.max(8, Math.min(vw - tw - 8, rawLeft))
        const arrowLeft = Math.max(10, Math.min(tw - 18, r.left + r.width / 2 - left - 4))
        setPos({ top: Math.round(top), left: Math.round(left), side, arrowLeft: Math.round(arrowLeft) })
      } else {
        let side: TipPos['side'] = 'right'
        let left = r.right + offset
        if (left + tw > vw - 8 && r.left - tw - offset >= 8) {
          left = r.left - tw - offset
          side = 'left'
        }
        const top = Math.max(8, Math.min(vh - th - 8, r.top + r.height / 2 - th / 2))
        const arrowTop = Math.max(10, Math.min(th - 18, r.top + r.height / 2 - top - 4))
        setPos({ top: Math.round(top), left: Math.round(left), side, arrowTop: Math.round(arrowTop) })
      }
    }
    update()
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    return () => {
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
    }
  }, [open, placement, offset])

  const childProps = (children.props || {}) as Record<string, unknown>
  // Do not read children.ref (React 18.3+ warns on element.ref access). Our Tooltip
  // children are plain host elements / NavLink buttons without forwarded refs to merge.
  const mergedRef = (node: HTMLElement | null) => {
    localRef.current = node
  }
  const callOrig = (key: string, e: unknown) => {
    const fn = childProps[key]
    if (typeof fn === 'function') (fn as (arg: unknown) => void)(e)
  }

  const trigger = React.cloneElement(children, {
    ref: mergedRef,
    onMouseEnter: (e: unknown) => {
      callOrig('onMouseEnter', e)
      show()
    },
    onMouseLeave: (e: unknown) => {
      callOrig('onMouseLeave', e)
      hide()
    },
    onFocus: (e: unknown) => {
      callOrig('onFocus', e)
      show()
    },
    onBlur: (e: unknown) => {
      callOrig('onBlur', e)
      hide()
    },
    onClick: (e: unknown) => {
      callOrig('onClick', e)
      hide()
    },
  } as Record<string, unknown>)

  let arrowStyle: React.CSSProperties = {}
  if (pos) {
    if (pos.side === 'right') arrowStyle = { left: -4, top: pos.arrowTop }
    else if (pos.side === 'left') arrowStyle = { right: -4, top: pos.arrowTop }
    else if (pos.side === 'bottom') arrowStyle = { bottom: -4, left: pos.arrowLeft }
    else arrowStyle = { top: -4, left: pos.arrowLeft }
  }

  return (
    <>
      {trigger}
      {open &&
        !disabled &&
        createPortal(
          <div
            ref={tipRef}
            role="tooltip"
            className="ui-tooltip"
            style={{
              top: pos ? pos.top : -9999,
              left: pos ? pos.left : -9999,
              visibility: pos ? 'visible' : 'hidden',
            }}
          >
            {label}
            {pos && <span className="ui-tooltip-arrow" style={arrowStyle} />}
          </div>,
          document.body
        )}
    </>
  )
}
